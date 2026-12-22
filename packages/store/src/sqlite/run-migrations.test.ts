import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { toMessageID, toSessionID } from '@atcx/contract';
import { buildSQLiteDialect } from '@zgeoff/kysely-bun-sqlite';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { Kysely } from 'kysely';
import invariant from 'tiny-invariant';
import { z } from 'zod';
import { createStateStore } from '../stores/create-state-store';
import { buildMockFleetEntry } from '../test-utils/build-mock-fleet-entry';
import { createMigratedStateDB } from '../test-utils/create-migrated-state-db';
import { MIGRATIONS } from './migrations';
import { openSQLite } from './open-sqlite';
import { runMigrations } from './run-migrations';
import type { StateStoreSchema } from './state-store-schema';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-store-');
  const dbPath = join(temporaryDirectory.path, 'state.db');

  createMigratedStateDB(dbPath);

  const sqlite = openSQLite(dbPath);

  const db = new Kysely<StateStoreSchema>({ dialect: buildSQLiteDialect(sqlite) });

  registerTestCleanup(async () => {
    await db.destroy();

    sqlite.close();
  });

  return { dbPath, sqlite, migrate: () => runMigrations(db) };
}

test('#runMigrations re-runs no migration when it reopens a migrated database', async () => {
  const ctx = setupTest();

  ctx.sqlite.run("UPDATE kysely_migration SET timestamp = '2001-01-01T00:00:00.000Z'");

  await ctx.migrate();

  const stamps = ctx.sqlite.query('SELECT timestamp FROM kysely_migration').values().flat();

  expect(stamps).toStrictEqual(
    Array.from({ length: Object.keys(MIGRATIONS).length }, () => '2001-01-01T00:00:00.000Z'),
  );
});

test('#runMigrations adds an empty answer text to the answered rows of a database from before the column', async () => {
  const ctx = setupTest();

  ctx.sqlite.run('ALTER TABLE events DROP COLUMN answer_text');

  ctx.sqlite.run(
    "INSERT INTO events (ts, atc_id, event, message, kind, detail) VALUES ('1970-01-01T00:00:02.000Z', 's1', 'SessionMessage', 'm-1', 'message-answered', 'the old preview')",
  );

  ctx.sqlite.run("DELETE FROM kysely_migration WHERE name = '034_add_events_answer_text'");

  await ctx.migrate();

  const upgraded = await createStateStore(ctx.dbPath);

  registerTestCleanup(() => upgraded.stop());

  const rows = z
    .array(z.object({ id: z.number(), answer_text: z.string().nullable() }))
    .parse(ctx.sqlite.query('SELECT id, answer_text FROM events').all());

  const [row] = rows;

  invariant(row !== undefined, 'no row');

  const answer = await upgraded.readAnswer(row.id);

  expect(rows).toStrictEqual([{ id: row.id, answer_text: null }]);

  expect(answer).toStrictEqual({
    id: row.id,
    at: 2000,
    atcID: toSessionID('s1'),
    agentSessionID: null,
    message: toMessageID('m-1'),
    text: 'the old preview',
    complete: false,
  });
});

test('#runMigrations upgrades a database from before runtime auth and keeps every existing row', async () => {
  const ctx = setupTest();

  const entry = buildMockFleetEntry({
    sessionID: toSessionID('s1'),
    target: 'box',
    targetIdentity: 'remote:0123456789abcdef',
  });

  const seeded = await createStateStore(ctx.dbPath);

  registerTestCleanup(() => seeded.stop());

  await seeded.writeFleet([entry]);

  await seeded.recordSpawnDir(
    '/x',
    { target: 'box', targetIdentity: 'remote:0123456789abcdef' },
    1000,
  );

  await seeded.stop();

  ctx.sqlite.run('DROP TABLE runtime_auth_grant');
  ctx.sqlite.run('DROP TABLE runtime_auth_binding');
  ctx.sqlite.run("DELETE FROM kysely_migration WHERE name = '025_create_runtime_auth'");

  await ctx.migrate();

  const upgraded = await createStateStore(ctx.dbPath);

  registerTestCleanup(() => upgraded.stop());

  const ledger = ctx.sqlite
    .query('SELECT name FROM kysely_migration ORDER BY name')
    .values()
    .flat()
    .slice(24, 27);

  const fleet = await upgraded.loadFleet();
  const dirs = await upgraded.readSpawnDirs();
  const binding = await upgraded.readAuthBinding(toSessionID('s1'));

  expect(fleet).toStrictEqual([entry]);

  expect(dirs).toStrictEqual([
    { cwd: '/x', grant: { target: 'box', targetIdentity: 'remote:0123456789abcdef' } },
  ]);

  expect(binding).toBeNull();

  expect(ledger).toStrictEqual([
    '025_create_runtime_auth',
    '026_add_fleet_resume_interrupted_turns',
    '027_create_published_record',
  ]);
});

test('#runMigrations keeps the fleet of a database from before stored name sources and crashes, and reads each name as automatic', async () => {
  const ctx = setupTest();
  const entry = buildMockFleetEntry({ name: 'tide tables', exited: true });

  const seeded = await createStateStore(ctx.dbPath);

  registerTestCleanup(() => seeded.stop());

  await seeded.writeFleet([entry]);
  await seeded.stop();

  ctx.sqlite.run('ALTER TABLE fleet DROP COLUMN crashed');
  ctx.sqlite.run('ALTER TABLE fleet DROP COLUMN named_by');
  ctx.sqlite.run("DELETE FROM kysely_migration WHERE name = '052_add_fleet_named_by_crashed'");

  await ctx.migrate();

  const upgraded = await createStateStore(ctx.dbPath);

  registerTestCleanup(() => upgraded.stop());

  const fleet = await upgraded.loadFleet();

  expect(fleet).toStrictEqual([entry]);
});

test('#runMigrations carries every fleet row and column across the rebuild that lets two rows share an agent session id', async () => {
  const ctx = setupTest();

  const entry = buildMockFleetEntry({
    pinned: true,
    lastAttachedAt: 1000,
    exited: true,
    prompt: 'do it',
    result: 'done',
    transcriptPath: '/t.jsonl',
    model: 'opus',
    effort: 'high',
    target: 'box',
    targetIdentity: 'remote:0123456789abcdef',
    desired: 'sleep',
    hostKey: toSessionID('s-host'),
    authRevision: 2,
  });

  const seeded = await createStateStore(ctx.dbPath);

  registerTestCleanup(() => seeded.stop());

  await seeded.writeFleet([entry]);
  await seeded.stop();

  ctx.sqlite.run(
    "DELETE FROM kysely_migration WHERE name = '031_rebuild_fleet_without_unique_agent_session_id'",
  );

  ctx.sqlite.run('DROP INDEX fleet_agent_session_id');

  await ctx.migrate();

  const upgraded = await createStateStore(ctx.dbPath);

  registerTestCleanup(() => upgraded.stop());

  const fleet = await upgraded.loadFleet();

  expect(fleet).toStrictEqual([entry]);
});

test('#runMigrations renames reports to notes and accepted to queued in a database from before the rename', async () => {
  const ctx = setupTest();

  ctx.sqlite.run('DROP INDEX events_note_id');
  ctx.sqlite.run('ALTER TABLE events RENAME COLUMN note_id TO report_id');
  ctx.sqlite.run('ALTER TABLE events RENAME COLUMN note_text TO report_text');
  ctx.sqlite.run('CREATE UNIQUE INDEX events_report_id ON events (report_id)');

  ctx.sqlite.run(
    "INSERT INTO events (ts, atc_id, event, message, kind, report_id, report_text) VALUES ('t1', 's1', 'SessionReport', 'progress', 'report', 'r-1', 'whole text')",
  );

  ctx.sqlite.run(
    "INSERT INTO events (ts, atc_id, event, message, kind) VALUES ('t2', 's1', 'SessionMessage', 'm-1', 'message-accepted')",
  );

  ctx.sqlite.run(
    "INSERT INTO events (ts, atc_id, event, message, kind) VALUES ('t3', 's1', 'SessionMessage', 'm-2', 'message-delivered')",
  );

  ctx.sqlite.run(
    "INSERT INTO messages (id, atc_id, sender, text, status, sent_at) VALUES ('m-1', 's1', 'a', 'hi', 'accepted', 1), ('m-2', 's1', 'a', 'yo', 'delivered', 2)",
  );

  ctx.sqlite.run(
    'INSERT INTO idempotency (principal, operation, key, payload_hash, state, effect_ref, result, created_at, updated_at) VALUES ' +
      "('p', 'session.message', 'k-1', 'h', 'completed', 'm-1', '{\"message\":\"m-1\",\"status\":\"accepted\"}', 1, 1), " +
      "('p', 'session.spawn', 'k-2', 'h', 'completed', 's2', '{\"session\":\"s2\"}', 1, 1)",
  );

  ctx.sqlite.run(
    "DELETE FROM kysely_migration WHERE name = '028_rename_reports_to_notes_and_accepted_to_queued'",
  );

  await ctx.migrate();

  const events = ctx.sqlite
    .query('SELECT event, kind, note_id, note_text FROM events ORDER BY id')
    .all();

  const statuses = ctx.sqlite.query('SELECT status FROM messages ORDER BY id').values().flat();
  const results = ctx.sqlite.query('SELECT result FROM idempotency ORDER BY key').values().flat();

  const indexes = ctx.sqlite
    .query("SELECT name FROM sqlite_master WHERE name LIKE 'events_%id'")
    .values()
    .flat();

  expect(events).toStrictEqual([
    { event: 'SessionNote', kind: 'note', note_id: 'r-1', note_text: 'whole text' },
    { event: 'SessionMessage', kind: 'message-queued', note_id: null, note_text: null },
    { event: 'SessionMessage', kind: 'message-delivered', note_id: null, note_text: null },
  ]);

  expect(statuses).toStrictEqual(['queued', 'delivered']);
  expect(results).toStrictEqual(['{"message":"m-1","status":"queued"}', '{"session":"s2"}']);
  expect(indexes).toContain('events_note_id');
  expect(indexes).not.toContain('events_report_id');
});

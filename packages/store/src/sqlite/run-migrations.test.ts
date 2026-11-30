import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { buildSQLiteDialect } from '@zgeoff/kysely-bun-sqlite';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { Kysely } from 'kysely';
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

  return { sqlite, migrate: () => runMigrations(db) };
}

test('#runMigrations re-runs no migration when it reopens a migrated database', async () => {
  const ctx = setupTest();

  ctx.sqlite.run("UPDATE kysely_migration SET timestamp = 'sentinel'");

  await ctx.migrate();

  const stamps = ctx.sqlite.query('SELECT timestamp FROM kysely_migration').values().flat();

  expect(stamps).toStrictEqual(
    Array.from({ length: Object.keys(MIGRATIONS).length }, () => 'sentinel'),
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

  const rows = ctx.sqlite.query('SELECT detail, answer_text FROM events').all();

  expect(rows).toStrictEqual([{ detail: 'the old preview', answer_text: null }]);
});

test('#runMigrations upgrades a database from before runtime auth and keeps every existing row', async () => {
  const ctx = setupTest();

  ctx.sqlite.run("INSERT INTO fleet (session_id, name, cwd) VALUES ('s1', 'first', '/x')");

  ctx.sqlite.run(
    "INSERT INTO spawn_history (cwd, target, target_identity, last_spawn) VALUES ('/x', 'box', 'remote:0123456789abcdef', 1000)",
  );

  ctx.sqlite.run('DROP TABLE runtime_auth_grant');
  ctx.sqlite.run('DROP TABLE runtime_auth_binding');
  ctx.sqlite.run("DELETE FROM kysely_migration WHERE name = '025_create_runtime_auth'");

  await ctx.migrate();

  const fleet = ctx.sqlite.query('SELECT session_id, name, cwd FROM fleet').all();
  const dirs = ctx.sqlite.query('SELECT cwd, target, target_identity FROM spawn_history').all();
  const bindings = ctx.sqlite.query('SELECT host_key FROM runtime_auth_binding').all();
  const grants = ctx.sqlite.query('SELECT host_key FROM runtime_auth_grant').all();

  const ledger = ctx.sqlite
    .query('SELECT name FROM kysely_migration ORDER BY name')
    .values()
    .flat()
    .slice(24, 27);

  expect(fleet).toStrictEqual([{ session_id: 's1', name: 'first', cwd: '/x' }]);

  expect(dirs).toStrictEqual([
    { cwd: '/x', target: 'box', target_identity: 'remote:0123456789abcdef' },
  ]);

  expect(bindings).toStrictEqual([]);
  expect(grants).toStrictEqual([]);

  expect(ledger).toStrictEqual([
    '025_create_runtime_auth',
    '026_add_fleet_resume_interrupted_turns',
    '027_create_published_record',
  ]);
});

test('#runMigrations carries every fleet row and column across the rebuild that lets two rows share an agent session id', async () => {
  const ctx = setupTest();

  ctx.sqlite.run('DROP INDEX fleet_agent_session_id');
  ctx.sqlite.run('CREATE UNIQUE INDEX fleet_agent_session_id ON fleet (agent_session_id)');

  ctx.sqlite.run(
    `INSERT INTO fleet (session_id, agent_session_id, name, cwd, pinned, last_attached, agent, exited, parent_session_id, prompt, result, transcript_path, model, effort, plugin_dirs, target, target_identity, desired, host_key, auth_revision, agent_home, suspended, atc_access, spawner_session_id, trusted_root) VALUES ('s1', 'c1', 'first', '/x', 1, 1000, 'claude', 1, 's-parent', 'do it', 'done', '/t.jsonl', 'opus', 'high', '["/p"]', 'box', 'remote:0123456789abcdef', 'sleep', 's-host', 2, '/home/a', 1, 'full', 's-spawner', '/root')`,
  );

  ctx.sqlite.run(
    "DELETE FROM kysely_migration WHERE name = '031_rebuild_fleet_without_unique_agent_session_id'",
  );

  await ctx.migrate();

  const fleet = ctx.sqlite.query('SELECT * FROM fleet').all();

  const index = ctx.sqlite
    .query(
      "SELECT name, \"unique\" FROM pragma_index_list('fleet') WHERE name = 'fleet_agent_session_id'",
    )
    .all();

  expect(fleet).toStrictEqual([
    {
      session_id: 's1',
      agent_session_id: 'c1',
      name: 'first',
      cwd: '/x',
      pinned: 1,
      last_attached: 1000,
      agent: 'claude',
      exited: 1,
      parent_session_id: 's-parent',
      prompt: 'do it',
      result: 'done',
      transcript_path: '/t.jsonl',
      model: 'opus',
      effort: 'high',
      plugin_dirs: '["/p"]',
      target: 'box',
      target_identity: 'remote:0123456789abcdef',
      desired: 'sleep',
      host_key: 's-host',
      auth_revision: 2,
      agent_home: '/home/a',
      suspended: 1,
      atc_access: 'full',
      spawner_session_id: 's-spawner',
      trusted_root: '/root',
    },
  ]);

  expect(index).toStrictEqual([{ name: 'fleet_agent_session_id', unique: 0 }]);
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

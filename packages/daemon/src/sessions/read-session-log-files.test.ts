import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { toAgentSessionID } from '@atcx/contract';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildTestLogSpec } from '../test-utils/build-test-log-spec';
import { createLogHost } from './create-log-host';
import { isLogSessionID, readSessionLogFiles } from './read-session-log-files';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-session-log-files-');
  const home = temporaryDirectory.path;
  const id = toAgentSessionID('sess-1');

  mkdirSync(join(home, 'projects', 'p1', id, 'notes'), { recursive: true });
  mkdirSync(join(home, 'projects', 'p1', id, 'auth'), { recursive: true });

  return {
    id,
    home,
    spec: buildTestLogSpec(home),
    host: createLogHost({ runCommand: runLocalCommand }, 'local'),
  };
}

test('it finds the main log, its notes and nothing else of the folder', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.home, 'projects', 'p1', `${ctx.id}.jsonl`), '{"text":"a"}\n');
  writeFileSync(join(ctx.home, 'projects', 'p1', ctx.id, 'notes', 'a1.jsonl'), '{"text":"b"}\n');
  writeFileSync(join(ctx.home, 'projects', 'p1', ctx.id, 'auth', 'token.json'), 'secret');
  writeFileSync(join(ctx.home, 'projects', 'p1', 'other.jsonl'), '{"text":"c"}\n');

  const found = await readSessionLogFiles(ctx.host, ctx.spec, {
    home: ctx.home,
    agentSessionID: ctx.id,
  });

  expect(found?.files).toStrictEqual([
    { name: `${ctx.id}.jsonl`, size: 13, thread: 'main' },
    { name: `${ctx.id}/notes/a1.jsonl`, size: 13, thread: 'a1' },
  ]);
});

test('it finds no logs of a session that has none', async () => {
  const ctx = setupTest();

  const found = await readSessionLogFiles(ctx.host, ctx.spec, {
    home: ctx.home,
    agentSessionID: ctx.id,
  });

  expect(found).toBeNull();
});

test.each([
  ['a path', '../../etc/passwd'],
  ['an empty id', ''],
  ['an id with a space', 'a b'],
])('it refuses %s as a session id', async (_label, id) => {
  const ctx = setupTest();

  const found = await readSessionLogFiles(ctx.host, ctx.spec, {
    home: ctx.home,
    agentSessionID: toAgentSessionID(id),
  });

  expect([isLogSessionID(id), found]).toStrictEqual([false, null]);
});

test('it finds a main log in any of the folders the spec searches', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.home, 'archive', 'p9'), { recursive: true });
  writeFileSync(join(ctx.home, 'archive', 'p9', `${ctx.id}.jsonl`), '{"text":"a"}\n');

  const found = await readSessionLogFiles(
    ctx.host,
    {
      ...ctx.spec,
      searchFolders: [
        { folder: 'projects', depth: 2 },
        { folder: 'archive', depth: 2 },
      ],
    },
    { home: ctx.home, agentSessionID: ctx.id },
  );

  expect([found?.where, found?.files]).toStrictEqual([
    { home: ctx.home, folder: 'archive/p9' },
    [{ name: `${ctx.id}.jsonl`, size: 13, thread: 'main' }],
  ]);
});

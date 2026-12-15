import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  linkSync,
  mkdirSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import type { AgentAdapter, ExecutionProvider } from '@atc/plugin-api';
import { buildMockAgentAdapter } from '@atc/plugin-api/test-utils/build-mock-agent-adapter';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { toAgentSessionID, toSessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { findExecutionRefusal } from '../fleet/find-execution-refusal';
import { buildMockSession } from '../test-utils/build-mock-session';
import { buildStubLocalProvider } from '../test-utils/build-stub-local-provider';
import { buildStubMemoryProvider } from '../test-utils/build-stub-memory-provider';
import { buildTestLogSpec } from '../test-utils/build-test-log-spec';
import { createLogExports } from './create-log-exports';
import { READ_LOG_FILE_SCRIPT } from './create-log-host';
import { createSessionLogs } from './create-session-logs';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-session-logs-');
  const root = temporaryDirectory.path;
  const session = toSessionID('s-1');
  const agent = toAgentSessionID('agent-1');
  const reportedAgent = toAgentSessionID('agent-reported');
  const localHome = join(root, 'home');
  const guest = join(root, 'guest');
  const remoteHome = join(guest, 'sessions', session);

  // A provider that says its host is remote and runs each command on this machine, in the place a
  // remote host would keep its files.
  const remoteProvider = buildStubMemoryProvider({
    kind: 'remote',
    remote: true,
    guest: { directory: guest, atc: null },
    runCommand: runLocalCommand,
  });

  const readService = (
    provider: ExecutionProvider,
    adapter: AgentAdapter,
    options: {
      readonly requireExecution?: () => { provider: ExecutionProvider; identity: string };
      readonly maxExportBytes?: number;
    } = {},
  ) =>
    createSessionLogs({
      ...(options.maxExportBytes === undefined ? {} : { maxExportBytes: options.maxExportBytes }),
      manager: {
        sessions: [
          buildMockSession({
            id: session,
            agentSessionID: reportedAgent,
            logAgentSessionID: agent,
            hostKey: session,
          }),
        ],
        findSessionAdapter: () => adapter,
        findProvider: () => provider,
        requireExecution: options.requireExecution ?? (() => ({ provider, identity: 'stub' })),
      },
      exports: createLogExports({
        directory: join(root, 'exports', provider.kind),
        clock: buildStubClock(0),
        secret: new Uint8Array(32).fill(5),
      }),
      secret: new Uint8Array(32).fill(5),
      log: () => {},
    });

  const localFolder = join(localHome, 'projects', 'p1');
  const remoteFolder = join(remoteHome, 'projects', 'p1');

  mkdirSync(join(localFolder, agent, 'notes'), { recursive: true });
  mkdirSync(join(remoteFolder, agent, 'notes'), { recursive: true });

  return {
    root,
    session,
    agent,
    localFolder,
    remoteFolder,
    local: readService(
      buildStubLocalProvider(),
      buildMockAgentAdapter({ logFiles: buildTestLogSpec(localHome) }),
    ),
    remote: readService(
      remoteProvider,
      buildMockAgentAdapter({ logFiles: buildTestLogSpec(remoteHome) }),
    ),
    unsupported: readService(buildStubLocalProvider(), buildMockAgentAdapter()),
    growing: readService(
      buildStubLocalProvider({
        runCommand: (spec) => {
          if (spec.argv[2] === READ_LOG_FILE_SCRIPT) {
            appendFileSync(join(localFolder, `${agent}.jsonl`), 'x'.repeat(65_526));
          }

          return runLocalCommand(spec);
        },
      }),
      buildMockAgentAdapter({ logFiles: buildTestLogSpec(localHome) }),
      { maxExportBytes: 1000 },
    ),
    small: readService(
      buildStubLocalProvider(),
      buildMockAgentAdapter({ logFiles: buildTestLogSpec(localHome) }),
      { maxExportBytes: 1000 },
    ),
    shrinking: readService(
      buildStubLocalProvider({
        runCommand: (spec) => {
          if (spec.argv[2] === READ_LOG_FILE_SCRIPT) {
            truncateSync(join(localFolder, `${agent}.jsonl`), 2);
          }

          return runLocalCommand(spec);
        },
      }),
      buildMockAgentAdapter({ logFiles: buildTestLogSpec(localHome) }),
    ),
    failing: readService(
      buildStubMemoryProvider({
        kind: 'remote',
        remote: true,
        guest: { directory: guest, atc: null },
        runCommand: () =>
          Promise.reject(new AtcError('host_unavailable', 'box-7 cannot be used: /root/secret')),
      }),
      buildMockAgentAdapter({ logFiles: buildTestLogSpec(remoteHome) }),
    ),
    misconfigured: readService(
      buildStubLocalProvider(),
      buildMockAgentAdapter({ logFiles: buildTestLogSpec(localHome) }),
      {
        requireExecution: () => {
          const refusal = findExecutionRefusal(
            new Map(),
            [
              {
                scope: 'config',
                problem: 'config_malformed',
                path: '/synthetic/atc/config.json',
                detail: 'unexpected token in /synthetic/atc/config.json',
              },
            ],
            { target: 'local', targetIdentity: null },
            'run',
          );

          invariant(refusal !== null, 'expected a refusal');
          throw refusal;
        },
      },
    ),

    // An adapter that keeps its transcript in a store, for a session whose target is gone.
    stored: readService(
      buildStubLocalProvider(),
      buildMockAgentAdapter({
        logFiles: buildTestLogSpec(localHome),
        readTranscript: () =>
          Promise.resolve(
            ['Write the notes.', 'The notes are written.', 'Count the notes.'].map((text) => ({
              thread: 'main',
              role: 'user' as const,
              at: null,
              blocks: [{ type: 'text' as const, text }],
              truncated: false,
            })),
          ),
      }),
      {
        requireExecution: () => {
          throw new AtcError('target_unavailable', 'the target the session ran on is gone');
        },
      },
    ),
    writeLogs: (folder: string) => {
      writeFileSync(join(folder, `${agent}.jsonl`), '{"text":"main one"}\n{"text":"main two"}\n');
      writeFileSync(join(folder, agent, 'notes', 'sub-1.jsonl'), '{"text":"sub one"}\n');
      writeFileSync(join(folder, agent, 'auth.json'), 'secret');
    },
    listArchive: (base64: string) => {
      const tar = Bun.gunzipSync(Buffer.from(base64, 'base64'));
      const names: string[] = [];

      for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
        const header = Buffer.from(tar.subarray(at, at + 512));
        const size = Number.parseInt(header.toString('ascii', 124, 136), 8);

        names.push(header.toString('utf8', 0, 100).replace(/\0.*$/u, ''));

        at += 512 + Math.ceil(size / 512) * 512;
      }

      return names.toSorted();
    },
  };
}

test('it reads the main log and the subagent log of a local session whole', async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.localFolder);

  const read = await ctx.local.loadFullTranscript(ctx.session, 'owner', null, 50);

  invariant(typeof read !== 'string', 'expected a page');

  expect(read.rows.map((row) => [row.thread, row.blocks])).toStrictEqual([
    ['main', [{ type: 'text', text: 'main one' }]],
    ['main', [{ type: 'text', text: 'main two' }]],
    ['sub-1', [{ type: 'text', text: 'sub one' }]],
  ]);
});

test('it reads the log of the agent session atc recorded, not the one a report named', async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.localFolder);

  writeFileSync(join(ctx.localFolder, 'agent-reported.jsonl'), '{"text":"someone else"}\n');

  const read = await ctx.local.loadFullTranscript(ctx.session, 'owner', null, 50);

  invariant(typeof read !== 'string', 'expected a page');

  expect(read.rows.map((row) => row.blocks)).toStrictEqual([
    [{ type: 'text', text: 'main one' }],
    [{ type: 'text', text: 'main two' }],
    [{ type: 'text', text: 'sub one' }],
  ]);
});

test('it reads the main log and the subagent log of a session on a remote host whole', async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.remoteFolder);

  const read = await ctx.remote.loadFullTranscript(ctx.session, 'owner', null, 50);

  invariant(typeof read !== 'string', 'expected a page');

  expect(read.rows.map((row) => [row.thread, row.blocks])).toStrictEqual([
    ['main', [{ type: 'text', text: 'main one' }]],
    ['main', [{ type: 'text', text: 'main two' }]],
    ['sub-1', [{ type: 'text', text: 'sub one' }]],
  ]);
});

test('it continues a full read from its cursor', async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.localFolder);

  const first = await ctx.local.loadFullTranscript(ctx.session, 'owner', null, 1);

  invariant(typeof first !== 'string', 'expected a page');

  const second = await ctx.local.loadFullTranscript(ctx.session, 'owner', first.cursor, 50);

  invariant(typeof second !== 'string', 'expected a page');

  expect(second.rows.map((row) => row.blocks)).toStrictEqual([
    [{ type: 'text', text: 'main two' }],
    [{ type: 'text', text: 'sub one' }],
  ]);
});

test("it reads the transcript an adapter keeps in a store, with the session's target gone", async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.localFolder);

  const read = await ctx.stored.loadFullTranscript(ctx.session, 'owner', null, 50);

  expect(read).toStrictEqual({
    rows: [
      {
        thread: 'main',
        role: 'user',
        at: null,
        blocks: [{ type: 'text', text: 'Write the notes.' }],
        truncated: false,
      },
      {
        thread: 'main',
        role: 'user',
        at: null,
        blocks: [{ type: 'text', text: 'The notes are written.' }],
        truncated: false,
      },
      {
        thread: 'main',
        role: 'user',
        at: null,
        blocks: [{ type: 'text', text: 'Count the notes.' }],
        truncated: false,
      },
    ],
    cursor: expect.any(String),
    more: false,
  });
});

test('it continues a read of a stored transcript from its cursor', async () => {
  const ctx = setupTest();

  const first = await ctx.stored.loadFullTranscript(ctx.session, 'owner', null, 2);

  invariant(typeof first !== 'string', 'expected a page');

  const second = await ctx.stored.loadFullTranscript(ctx.session, 'owner', first.cursor, 50);

  invariant(typeof second !== 'string', 'expected a page');

  expect({
    first: first.more,
    second: [second.rows.map((row) => row.blocks), second.more],
  }).toStrictEqual({
    first: true,
    second: [[[{ type: 'text', text: 'Count the notes.' }]], false],
  });
});

test('it refuses the cursor of a full read to another caller', async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.localFolder);

  const first = await ctx.local.loadFullTranscript(ctx.session, 'owner', null, 1);

  invariant(typeof first !== 'string', 'expected a page');

  const outcome = ctx.local.loadFullTranscript(ctx.session, 'client:other', first.cursor, 50);

  expect(outcome).rejects.toMatchObject({ code: 'bad_args' });
});

test('it reads an empty page when the session has no log yet', async () => {
  const ctx = setupTest();

  const read = await ctx.local.loadFullTranscript(ctx.session, 'owner', null, 50);

  invariant(typeof read !== 'string', 'expected a page');

  expect([read.rows, read.more]).toStrictEqual([[], false]);
});

test('it answers missing for an unknown session', async () => {
  const ctx = setupTest();

  const read = await ctx.local.loadFullTranscript(toSessionID('nope'), 'owner', null, 50);

  expect(read).toBe('missing');
});

test('it shows no text of the host when the host refuses a read of the log', () => {
  const ctx = setupTest();
  const outcome = ctx.failing.loadFullTranscript(ctx.session, 'owner', null, 50);

  expect(outcome).rejects.toMatchObject({
    code: 'internal',
    message: 'the session log could not be read',
  });
});

test('it shows no config path in a full read that the config file refuses', () => {
  const ctx = setupTest();
  const read = ctx.misconfigured.loadFullTranscript(ctx.session, 'owner', null, 50);
  const pathless: unknown = expect.not.stringContaining('/synthetic');

  expect(read).rejects.toMatchObject({
    code: 'target_config_invalid',
    message: pathless,
    data: { problem: 'config_malformed' },
  });
});

test('it shows no config path in an export that the config file refuses', () => {
  const ctx = setupTest();
  const exported = ctx.misconfigured.exportSessionLog(ctx.session, 'owner', null);
  const pathless: unknown = expect.not.stringContaining('/synthetic');

  expect(exported).rejects.toMatchObject({
    code: 'target_config_invalid',
    message: pathless,
    data: { problem: 'config_malformed' },
  });
});

test('it answers unsupported for an agent with no log spec', async () => {
  const ctx = setupTest();

  const read = await ctx.unsupported.loadFullTranscript(ctx.session, 'owner', null, 50);
  const exported = await ctx.unsupported.exportSessionLog(ctx.session, 'owner', null);

  expect([read, exported]).toStrictEqual(['unsupported', 'unsupported']);
});

test('it exports the main log and the subagent log and no other file', async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.localFolder);

  const chunk = await ctx.local.exportSessionLog(ctx.session, 'owner', null);

  invariant(typeof chunk !== 'string', 'expected a chunk');

  expect(ctx.listArchive(chunk.data)).toStrictEqual([
    `${ctx.agent}.jsonl`,
    `${ctx.agent}/notes/sub-1.jsonl`,
  ]);
});

test('it exports the logs of a session on a remote host', async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.remoteFolder);

  const chunk = await ctx.remote.exportSessionLog(ctx.session, 'owner', null);

  invariant(typeof chunk !== 'string', 'expected a chunk');

  expect(ctx.listArchive(chunk.data)).toStrictEqual([
    `${ctx.agent}.jsonl`,
    `${ctx.agent}/notes/sub-1.jsonl`,
  ]);
});

test('it leaves a linked log out of an export', async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.localFolder);

  writeFileSync(join(ctx.root, 'secret.jsonl'), 'secret\n');

  symlinkSync(
    join(ctx.root, 'secret.jsonl'),
    join(ctx.localFolder, ctx.agent, 'notes', 'sub-2.jsonl'),
  );

  const chunk = await ctx.local.exportSessionLog(ctx.session, 'owner', null);

  invariant(typeof chunk !== 'string', 'expected a chunk');

  expect(ctx.listArchive(chunk.data)).toStrictEqual([
    `${ctx.agent}.jsonl`,
    `${ctx.agent}/notes/sub-1.jsonl`,
  ]);
});

test('it leaves a hard-linked log out of an export', async () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.localFolder);

  writeFileSync(join(ctx.root, 'secret.jsonl'), 'secret\n');

  linkSync(
    join(ctx.root, 'secret.jsonl'),
    join(ctx.localFolder, ctx.agent, 'notes', 'sub-2.jsonl'),
  );

  const chunk = await ctx.local.exportSessionLog(ctx.session, 'owner', null);

  invariant(typeof chunk !== 'string', 'expected a chunk');

  expect(ctx.listArchive(chunk.data)).toStrictEqual([
    `${ctx.agent}.jsonl`,
    `${ctx.agent}/notes/sub-1.jsonl`,
  ]);
});

test('it fails an export when a log shrinks after the listing', () => {
  const ctx = setupTest();

  ctx.writeLogs(ctx.localFolder);

  const outcome = ctx.shrinking.exportSessionLog(ctx.session, 'owner', null);

  expect(outcome).rejects.toMatchObject({ code: 'host_unavailable' });
});

test('it names the size when the archive passes the limit of an export', () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.localFolder, `${ctx.agent}.jsonl`), randomBytes(1000));

  const outcome = ctx.small.exportSessionLog(ctx.session, 'owner', null);

  expect(outcome).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'export_too_large', size: expect.any(Number), limit: 1000 },
  });
});

test('it counts the whole blocks it reads toward the limit of an export', () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.localFolder, `${ctx.agent}.jsonl`), '{"text":1}');

  const outcome = ctx.growing.exportSessionLog(ctx.session, 'owner', null);

  expect(outcome).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'export_too_large', size: 65_536, limit: 1000 },
  });
});

test('it refuses to export a session that has no log yet', () => {
  const ctx = setupTest();
  const outcome = ctx.local.exportSessionLog(ctx.session, 'owner', null);

  expect(outcome).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'no_log' },
  });
});

test('it names the size when the logs pass the limit of an export', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.localFolder, `${ctx.agent}.jsonl`), '{"text":"x"}\n');

  await Bun.write(join(ctx.localFolder, `${ctx.agent}.jsonl`), new Uint8Array(70 * 1_048_576));

  const outcome = ctx.local.exportSessionLog(ctx.session, 'owner', null);

  expect(outcome).rejects.toMatchObject({
    code: 'unsupported_operation',
    data: { problem: 'export_too_large', size: 73_400_320 },
  });
});

test('it reads the stored result that a tool result line only previews', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.localFolder, ctx.agent, 'results'), { recursive: true });
  writeFileSync(join(ctx.localFolder, ctx.agent, 'results', 'big-1.txt'), 'the whole result');

  writeFileSync(
    join(ctx.localFolder, `${ctx.agent}.jsonl`),
    '{"result":"stored results/big-1.txt"}\n',
  );

  const read = await ctx.local.loadFullTranscript(ctx.session, 'owner', null, 50);

  invariant(typeof read !== 'string', 'expected a page');

  expect(read.rows.map((row) => row.blocks)).toStrictEqual([
    [{ type: 'tool_result', toolUseID: 't-1', text: 'the whole result', isError: false }],
  ]);
});

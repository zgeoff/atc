import { expect, test } from 'bun:test';
import { getRecord } from '@atc/core/test-utils/get-record';
import { getString } from '@atc/core/test-utils/get-string';
import { waitForEvent } from '@atc/protocol/test-utils/wait-for-event';
import { waitFor } from '@zgeoff/testing';
import { startStubAgentDaemon } from '../test-utils/start-stub-agent-daemon';
import { parseDaemonOverrides } from './parse-daemon-overrides';

function setupTest() {
  return startStubAgentDaemon({
    agents: (bins) => ({
      claude: { bin: bins.claude },
      grok: { bin: bins.grok },
      codex: { bin: bins.codex },
    }),
  });
}

test('it parses no override from an environment that sets none', () => {
  expect(parseDaemonOverrides({})).toStrictEqual({});
});

test('it parses the queue size and the tap grace the environment sets', () => {
  expect(parseDaemonOverrides({ ATC_QUEUE_BYTES: '4096', ATC_TAP_GRACE_MS: '0' })).toStrictEqual({
    queueBytes: 4096,
    tapGraceMs: 0,
  });
});

test.each([
  ['a queue size of 0', { ATC_QUEUE_BYTES: '0' }],
  ['a queue size that is no number', { ATC_QUEUE_BYTES: 'large' }],
  ['a negative tap grace', { ATC_TAP_GRACE_MS: '-1' }],
  ['a tap grace that is no number', { ATC_TAP_GRACE_MS: 'soon' }],
])('it leaves the default for %s', (_, env) => {
  expect(parseDaemonOverrides(env)).toStrictEqual({});
});

test('it spawns a grok session and captures a grok descriptor from SessionStart', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;
  const events = ctx.daemon.events;

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    agent: 'grok',
    cols: 80,
    rows: 24,
  });

  await waitForEvent(events, { ev: 'SessionState', session: { state: 'blocked' } });

  const listed = await client.sendRequest('session.list');

  expect(ok).toMatchObject({ session: { agent: 'grok', alive: true } });

  expect(listed).toMatchObject({
    sessions: [
      { state: 'blocked', agentSessionID: 'fake-grok-1', agent: 'grok', lastMsg: 'allow edit?' },
    ],
  });
});

test('it yanks a bare grok command for a grok session before its SessionStart', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  ctx.agents.holdStart('grok');

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    agent: 'grok',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  const answer = await client.sendRequest('session.resumeCommand', { session: id });

  expect(answer).toStrictEqual({ command: `cd '${ctx.home}' && grok` });
});

test('it yanks grok --resume for a grok session once its id is captured', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;
  const events = ctx.daemon.events;

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    agent: 'grok',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(events, {
    ev: 'SessionState',
    session: { agentSessionID: 'fake-grok-1' },
  });

  const answer = await client.sendRequest('session.resumeCommand', { session: id });

  expect(answer).toStrictEqual({
    command: `cd '${ctx.home}' && grok --resume fake-grok-1`,
  });
});

test('it spawns a codex session and captures its descriptor from SessionStart', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;
  const events = ctx.daemon.events;

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  await waitForEvent(events, { ev: 'SessionState', session: { state: 'done' } });

  const listed = await client.sendRequest('session.list');

  expect(ok).toMatchObject({ session: { agent: 'codex', alive: true } });

  expect(listed).toMatchObject({
    sessions: [{ state: 'done', agentSessionID: 'fake-codex-1', agent: 'codex' }],
  });
});

test('it builds a codex resume command once the codex id is captured', async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;
  const events = ctx.daemon.events;

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    agent: 'codex',
    cols: 80,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  await waitForEvent(events, {
    ev: 'SessionState',
    session: { agentSessionID: 'fake-codex-1' },
  });

  const answer = await client.sendRequest('session.resumeCommand', { session: id });

  expect(answer).toStrictEqual({
    command: `cd '${ctx.home}' && codex resume fake-codex-1`,
  });
});

test.each([['grok'], ['codex']])(
  'it answers session.read on a %s session with unsupported',
  async (agent) => {
    const ctx = await setupTest();

    const client = ctx.daemon.client;

    const ok = await client.sendRequest('session.spawn', {
      cwd: ctx.home,
      agent,
      cols: 80,
      rows: 24,
    });

    const id = getString(getRecord(ok, 'session'), 'id');

    await expect(client.sendRequest('session.read', { session: id })).rejects.toMatchObject({
      code: 'unsupported',
    });
  },
);

test("it runs and stores a resume request's own model and effort", async () => {
  const ctx = await setupTest();

  const client = ctx.daemon.client;

  const ok = await client.sendRequest('session.spawn', {
    cwd: ctx.home,
    resume: 'fake-1',
    model: 'haiku',
    effort: 'medium',
    cols: 400,
    rows: 24,
  });

  const id = getString(getRecord(ok, 'session'), 'id');

  const screen = await waitFor(async () => {
    const read = await client.sendRequest('session.screen', { session: id });

    expect(read['text']).toInclude('FAKE_CLAUDE_UP');

    return read;
  });

  const fleet = await waitFor(async () => {
    const listed = await client.sendRequest('fleet.list');

    expect(listed).toMatchObject({ fleet: [{ agentSessionID: 'fake-1' }] });

    return listed;
  });

  expect(screen['text']).toInclude('args: --model haiku --effort medium --add-dir ');
  expect(fleet).toMatchObject({ fleet: [{ model: 'haiku', effort: 'medium' }] });
});

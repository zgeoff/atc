import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from '@atc/core';
import { createGitFixture } from '@atc/core/test-utils/create-git-fixture';
import { getRecords } from '@atc/core/test-utils/get-records';
import { startInProcessMCP } from '@atc/mcp/test-utils/start-in-process-mcp';
import { runNote } from '@atc/reporters';
import { updateEnv, waitFor } from '@zgeoff/testing';
import invariant from 'tiny-invariant';
import { startStubAgentDaemon } from '../test-utils/start-stub-agent-daemon';

async function setupTest() {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  return { home: stub.home, mcp };
}

test('it reads a session record through a tool call', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const session = await ctx.mcp.spawnSession({ cwd: ctx.home, prompt: 'say hi' });
  const read = await ctx.mcp.sendToolCall('atc_session_get', { session });

  expect(read.isError).toBeUndefined();
  expect(JSON.parse(read.text)).toStrictEqual(read.structured);

  expect(read.structured).toMatchObject({
    session: { id: session },
    prompt: 'say hi',
    pending: null,
    result: null,
  });
});

test('it pages a session transcript through a tool call', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };

  writeFileSync(
    join(ctx.home, 'fake-transcript.jsonl'),
    [
      { type: 'user', message: { role: 'user', content: 'hello' } },
      {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'hi there' }] },
      },
    ]
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(''),
  );

  const session = await ctx.mcp.spawnSession({ cwd: ctx.home });

  const page = await waitFor(async () => {
    const read = await ctx.mcp.sendToolCall('atc_transcript_read', { session });

    expect(read.structured).toMatchObject({ rows: [{ text: 'hello' }, { text: 'hi there' }] });

    return read;
  });

  expect(page).toStrictEqual({
    isError: undefined,
    text: expect.toBeString(),
    structured: {
      rows: [
        { role: 'user', text: 'hello', tools: [], at: null },
        { role: 'assistant', text: 'hi there', tools: [], at: null },
      ],
      cursor: expect.toBeString(),
      more: false,
    },
  });

  expect(JSON.parse(page.text)).toStrictEqual(page.structured);
});

test('it reads fleet events through a tool call', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const session = await ctx.mcp.spawnSession({ cwd: ctx.home });
  const read = await ctx.mcp.sendToolCall('atc_events_read', { waitMs: 4000 });

  expect(JSON.parse(read.text)).toStrictEqual(read.structured);
  expect(read.structured?.['events']).toPartiallyContain({ kind: 'started', session });
});

test('it returns the whole text of a note its event previews, and the preview on request', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const session = await ctx.mcp.spawnSession({ cwd: ctx.home });

  const whole = `${'option '.repeat(150)}end`;

  updateEnv('ATC_SESSION_ID', session);
  updateEnv('ATC_SOCKET', ctx.daemon.reporterSocketPath);

  await runNote(
    'note',
    { message: '', messages: '', label: 'decision', turn: '' },
    { readStdin: () => Promise.resolve(whole), print: () => {}, exit: () => {} },
  );

  const full = await waitFor(async () => {
    const read = await ctx.mcp.sendToolCall('atc_events_read', {});

    const listed = read.structured?.['events'];

    expect(listed).toPartiallyContain({ kind: 'note' });

    return listed;
  });

  const preview = await ctx.mcp.sendToolCall('atc_events_read', { previewOnly: true });

  invariant(Array.isArray(full), 'the events read holds no events');

  const fullNote: unknown = full.find(
    (candidate: unknown) => isRecord(candidate) && candidate['kind'] === 'note',
  );

  invariant(isRecord(fullNote), 'the events read holds no note event');

  expect(fullNote).toStrictEqual({
    cursor: expect.toBeString(),
    at: expect.toBeNumber(),
    session,
    name: expect.toBeString(),
    kind: 'note',
    label: 'decision',
    detail: `${'option '.repeat(150).slice(0, 599)}…`,
    text: whole,
    complete: true,
  });

  expect(preview.structured?.['events']).toContainEqual({
    cursor: fullNote['cursor'],
    at: fullNote['at'],
    session,
    name: fullNote['name'],
    kind: 'note',
    label: 'decision',
    detail: `${'option '.repeat(150).slice(0, 599)}…`,
  });
});

test('it ends an events long-poll with no events when its wait runs out', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const polled = await ctx.mcp.sendToolCall('atc_events_read', { waitMs: 100 });

  expect(polled).toStrictEqual({
    isError: undefined,
    text: expect.toBeString(),
    structured: { events: [], cursor: expect.toBeString(), more: false },
  });
});

test('it answers a session list while an events long-poll is still waiting', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };

  const poll = ctx.mcp.sendToolCall('atc_events_read', { waitMs: 4000 });
  const list = ctx.mcp.sendToolCall('atc_sessions_list', {});

  const first = await Promise.race([poll.then(() => 'poll'), list.then(() => 'list')]);

  await ctx.mcp.spawnSession({ cwd: ctx.home });

  await poll;

  expect(first).toBe('list');
});

test('it ends an events long-poll when a session starts', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };

  const poll = ctx.mcp.sendToolCall('atc_events_read', { waitMs: 4000 });

  const session = await ctx.mcp.spawnSession({ cwd: ctx.home });
  const polled = await poll;

  expect(polled).toStrictEqual({
    isError: undefined,
    text: expect.toBeString(),
    structured: {
      events: [
        {
          cursor: expect.toBeString(),
          at: expect.toBeNumber(),
          session,
          name: expect.toBeString(),
          kind: 'started',
          detail: null,
        },
      ],
      cursor: expect.toBeString(),
      more: false,
    },
  });
});

test('it reports a rename it skipped because the agent named the session itself', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, mcp };

  writeFileSync(
    join(ctx.home, 'fake-transcript.jsonl'),
    `${JSON.stringify({ type: 'custom-title', customTitle: 'claude-named', sessionId: 'fake-1' })}\n`,
  );

  const session = await ctx.mcp.spawnSession({ cwd: ctx.home, name: 'typed' });

  await waitFor(async () => {
    const named = await ctx.mcp.sendToolCall('atc_sessions_list', {});

    expect(named.structured?.['sessions']).toStrictEqual([
      expect.objectContaining({ id: session, name: 'claude-named' }),
    ]);
  });

  const updated = await ctx.mcp.sendToolCall('atc_session_update', {
    session,
    name: 'from-mcp',
    pinned: true,
  });

  const listed = await ctx.mcp.sendToolCall('atc_sessions_list', {});

  expect(updated.isError).toBeUndefined();

  expect(updated.text).toBe(
    'updated, not renamed: the agent named this session itself with /rename, and a name the agent sets wins over one set here. Any pin or detach in the call applied.',
  );

  expect(listed.structured?.['sessions']).toStrictEqual([
    expect.objectContaining({ id: session, name: 'claude-named', pinned: true }),
  ]);
});

test('it renames a session the agent has not named', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, mcp };
  const session = await ctx.mcp.spawnSession({ cwd: ctx.home, name: 'typed' });
  const updated = await ctx.mcp.sendToolCall('atc_session_update', { session, name: 'from-mcp' });
  const listed = await ctx.mcp.sendToolCall('atc_sessions_list', {});

  expect(updated.text).toBe('updated');

  expect(listed.structured?.['sessions']).toStrictEqual([
    expect.objectContaining({ id: session, name: 'from-mcp' }),
  ]);
});

test("it adds to a session's scope through the MCP tool from outside the session", async () => {
  const stub = await startStubAgentDaemon();
  const fixture = await createGitFixture({ prefix: 'atc-mcp-record-' });

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, fixture, mcp };
  const session = await ctx.mcp.spawnSession({ cwd: ctx.fixture.work, name: 'worker' });

  const added = await ctx.mcp.sendToolCall('atc_session_scope_add', {
    session,
    scope: { branches: [{ name: 'main' }] },
  });

  expect(added.isError).toBeUndefined();

  expect(added.structured).toMatchObject({
    record: {
      session,
      scope: { branches: [{ name: 'main', repo: ctx.fixture.work }] },
    },
  });
});

test("it refuses the session's own MCP identity when it adds to its own scope", async () => {
  const stub = await startStubAgentDaemon();
  const fixture = await createGitFixture({ prefix: 'atc-mcp-record-' });

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, fixture, mcp };
  const session = await ctx.mcp.spawnSession({ cwd: ctx.fixture.work, name: 'worker' });

  const own = await startInProcessMCP({
    socketPath: ctx.daemon.socketPath,
    build: ctx.daemon.build,
    callerSessionID: session,
  });

  const refused = await own.sendToolCall('atc_session_scope_add', {
    session,
    scope: { branches: [{ name: 'main' }] },
  });

  const after = await ctx.mcp.sendToolCall('atc_session_get', { session });

  expect(refused.isError).toBe(true);

  expect(refused.text).toInclude(
    `session '${session}' cannot add to the scope of session '${session}'`,
  );

  expect(after.structured).toMatchObject({ sessionRecord: { scope: { branches: [] } } });
});

test('it spawns a session and lists it through tool calls', async () => {
  const ctx = await setupTest();

  const spawned = await ctx.mcp.sendToolCall('atc_session_spawn', {
    cwd: ctx.home,
    name: 'mcp-spawned',
  });

  expect(spawned.isError).toBeUndefined();
  expect(spawned.text).toInclude('"name": "mcp-spawned"');
  expect(spawned.text).toInclude('"agent": "claude"');

  const listed = await ctx.mcp.sendToolCall('atc_sessions_list', {});

  expect(listed.text).toInclude('mcp-spawned');
});

test('it reads a session screen through a tool call', async () => {
  const ctx = await setupTest();
  const session = await ctx.mcp.spawnSession({ cwd: ctx.home });

  const screen = await waitFor(async () => {
    const result = await ctx.mcp.sendToolCall('atc_terminal_read', { session });

    expect(result.isError).toBeUndefined();
    expect(result.text).toInclude('FAKE_CLAUDE_UP');

    return result.text;
  });

  expect(screen).toStartWith('FAKE_CLAUDE_UP args:');
});

test('it passes the model and effort of a spawn to the agent CLI', async () => {
  const ctx = await setupTest();
  const session = await ctx.mcp.spawnSession({ cwd: ctx.home, model: 'opus', effort: 'high' });

  const screen = await waitFor(async () => {
    const result = await ctx.mcp.sendToolCall('atc_terminal_read', { session });

    expect(result.text).toInclude('FAKE_CLAUDE_UP');

    return result.text;
  });

  expect(screen).toStartWith('FAKE_CLAUDE_UP args: --model opus --effort high --add-dir ');
});

test('it passes the plugin folders of a spawn to the agent CLI with ~ expanded', async () => {
  const ctx = await setupTest();

  mkdirSync(join(ctx.home, 'plugins', 'band'), { recursive: true });

  const session = await ctx.mcp.spawnSession({ cwd: ctx.home, pluginDirs: ['~/plugins/band'] });

  const screen = await waitFor(async () => {
    const result = await ctx.mcp.sendToolCall('atc_terminal_read', { session });

    expect(result.text).toInclude('FAKE_CLAUDE_UP');

    return result.text;
  });

  // The terminal wraps the argument line, so the check drops every space and
  // line break.
  expect(screen.replaceAll(/\s/gu, '')).toEndWith(
    `--plugin-dir${join(ctx.home, 'plugins', 'band')}`,
  );
});

test('it shows the plugin folders a session was spawned with in atc_session_get', async () => {
  const ctx = await setupTest();

  mkdirSync(join(ctx.home, 'plugins', 'band'), { recursive: true });

  const session = await ctx.mcp.spawnSession({ cwd: ctx.home, pluginDirs: ['~/plugins/band'] });
  const got = await ctx.mcp.sendToolCall('atc_session_get', { session });

  expect(got.structured).toMatchObject({
    session: { id: session, pluginDirs: [join(ctx.home, 'plugins', 'band')] },
  });
});

test('it reports plugin folders as a spawn option of claude in atc_spawn_options_get', async () => {
  const ctx = await setupTest();
  const options = await ctx.mcp.sendToolCall('atc_spawn_options_get', {});

  invariant(options.structured, 'expected structured content');

  const claude = getRecords(options.structured, 'agents').find((agent) => agent['id'] === 'claude');

  expect(claude).toMatchObject({
    spawnOptions: { pluginDirs: { supported: true, available: true } },
  });
});

test('it reports an unregistered agent id as a failed tool call', async () => {
  const ctx = await setupTest();

  const failed = await ctx.mcp.sendToolCall('atc_session_spawn', {
    cwd: ctx.home,
    agent: 'gemini',
  });

  expect(failed).toStrictEqual({
    isError: true,
    text: expect.toInclude("unsupported: no adapter for agent 'gemini'"),
    structured: { code: 'unsupported' },
  });
});

test('it rejects an empty agent id as a failed tool call', async () => {
  const ctx = await setupTest();
  const failed = await ctx.mcp.sendToolCall('atc_session_spawn', { cwd: ctx.home, agent: '' });

  expect(failed).toStrictEqual({
    isError: true,
    text: 'Input validation error: Invalid arguments for tool atc_session_spawn: data/agent must NOT have fewer than 1 characters',
    structured: undefined,
  });
});

test('it stops a session without removing it and forgets it in a later call', async () => {
  const ctx = await setupTest();
  const session = await ctx.mcp.spawnSession({ cwd: ctx.home });
  const first = await ctx.mcp.sendToolCall('atc_session_stop', { session });
  const second = await ctx.mcp.sendToolCall('atc_session_stop', { session });
  const listed = await ctx.mcp.sendToolCall('atc_sessions_list', {});

  expect(first.structured).toStrictEqual({ stopped: true });
  expect(second.structured).toStrictEqual({ stopped: false });
  expect(listed.text).toInclude(session);

  const forgotten = await ctx.mcp.sendToolCall('atc_session_forget', { session });
  const after = await ctx.mcp.sendToolCall('atc_sessions_list', {});

  expect(forgotten.structured).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  expect(after.text).not.toInclude(session);
});

test('it nests a spawn from inside a session under that session', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const wrangler = await ctx.mcp.spawnSession({ cwd: ctx.home, name: 'wrangler' });

  const inner = await startInProcessMCP({
    socketPath: ctx.daemon.socketPath,
    build: ctx.daemon.build,
    callerSessionID: wrangler,
  });

  const worker = await inner.sendToolCall('atc_session_spawn', { cwd: ctx.home, name: 'worker' });

  expect(worker.isError).toBeUndefined();
  expect(worker.text).toInclude(`"parent": "${wrangler}"`);
});

test('it spawns a top-level session from inside a session when detached is set', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const wrangler = await ctx.mcp.spawnSession({ cwd: ctx.home, name: 'wrangler' });

  const inner = await startInProcessMCP({
    socketPath: ctx.daemon.socketPath,
    build: ctx.daemon.build,
    callerSessionID: wrangler,
  });

  const solo = await inner.sendToolCall('atc_session_spawn', {
    cwd: ctx.home,
    name: 'solo',
    detached: true,
  });

  expect(solo.isError).toBeUndefined();
  expect(solo.text).toInclude('"name": "solo"');
  expect(solo.text).not.toInclude('"parent"');
});

test('it leaves a detached spawn unpinned and forgettable when its caller is pinned', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const wrangler = await ctx.mcp.spawnSession({ cwd: ctx.home, name: 'wrangler' });

  const inner = await startInProcessMCP({
    socketPath: ctx.daemon.socketPath,
    build: ctx.daemon.build,
    callerSessionID: wrangler,
  });

  const solo = await inner.spawnSession({ cwd: ctx.home, name: 'solo', detached: true });

  await ctx.mcp.sendToolCall('atc_session_update', { session: wrangler, pinned: true });

  const listed = await ctx.mcp.sendToolCall('atc_sessions_list', {});
  const forgotten = await ctx.mcp.sendToolCall('atc_session_forget', { session: solo, stop: true });

  expect(listed.structured?.['sessions']).toIncludeAllPartialMembers([
    { id: wrangler, pinned: true },
    { id: solo, pinned: false },
  ]);

  expect(listed.structured?.['sessions']).not.toPartiallyContain({ id: solo, parent: wrangler });
  expect(forgotten.isError).toBeUndefined();

  expect(forgotten.structured).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });
});

test('it forgets a detached sub-session while its former parent stays pinned', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const wrangler = await ctx.mcp.spawnSession({ cwd: ctx.home, name: 'wrangler' });

  const inner = await startInProcessMCP({
    socketPath: ctx.daemon.socketPath,
    build: ctx.daemon.build,
    callerSessionID: wrangler,
  });

  const worker = await inner.spawnSession({ cwd: ctx.home, name: 'worker' });

  await ctx.mcp.sendToolCall('atc_session_update', { session: wrangler, pinned: true });

  const refused = await ctx.mcp.sendToolCall('atc_session_forget', {
    session: worker,
    stop: true,
  });

  const detached = await inner.sendToolCall('atc_session_update', {
    session: worker,
    parent: null,
  });

  const forgotten = await ctx.mcp.sendToolCall('atc_session_forget', {
    session: worker,
    stop: true,
  });

  const listed = await ctx.mcp.sendToolCall('atc_sessions_list', {});

  expect(refused.text).toStartWith('session_pinned');
  expect(detached.isError).toBeUndefined();

  expect(forgotten.structured).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  expect(listed.structured?.['sessions']).toStrictEqual([
    expect.objectContaining({ id: wrangler, pinned: true }),
  ]);
});

test('it forgets its own sub-session from inside its pinned session and stays pinned', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const wrangler = await ctx.mcp.spawnSession({ cwd: ctx.home, name: 'wrangler' });

  const inner = await startInProcessMCP({
    socketPath: ctx.daemon.socketPath,
    build: ctx.daemon.build,
    callerSessionID: wrangler,
  });

  const worker = await inner.spawnSession({ cwd: ctx.home, name: 'worker' });

  await ctx.mcp.sendToolCall('atc_session_update', { session: wrangler, pinned: true });

  const forgotten = await inner.sendToolCall('atc_session_forget', { session: worker, stop: true });
  const listed = await ctx.mcp.sendToolCall('atc_sessions_list', {});

  expect(forgotten.structured).toStrictEqual({
    forgotten: true,
    destroyed: false,
    workspace: { outcome: 'none' },
  });

  expect(listed.structured?.['sessions']).toStrictEqual([
    expect.objectContaining({ id: wrangler, pinned: true }),
  ]);
});

test('it refuses a forget from inside another session of a sub-session of a pinned session', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };
  const wrangler = await ctx.mcp.spawnSession({ cwd: ctx.home, name: 'wrangler' });

  const inner = await startInProcessMCP({
    socketPath: ctx.daemon.socketPath,
    build: ctx.daemon.build,
    callerSessionID: wrangler,
  });

  const worker = await inner.spawnSession({ cwd: ctx.home, name: 'worker' });
  const bystander = await ctx.mcp.spawnSession({ cwd: ctx.home, name: 'bystander' });

  const outer = await startInProcessMCP({
    socketPath: ctx.daemon.socketPath,
    build: ctx.daemon.build,
    callerSessionID: bystander,
  });

  await ctx.mcp.sendToolCall('atc_session_update', { session: wrangler, pinned: true });

  const refused = await outer.sendToolCall('atc_session_forget', { session: worker, stop: true });

  expect(refused.text).toStartWith('session_pinned');
});

test('it spawns a top-level session when the caller id matches no session', async () => {
  const stub = await startStubAgentDaemon();

  const mcp = await startInProcessMCP({
    socketPath: stub.daemon.socketPath,
    build: stub.daemon.build,
  });

  const ctx = await { home: stub.home, daemon: stub.daemon, mcp };

  const stray = await startInProcessMCP({
    socketPath: ctx.daemon.socketPath,
    build: ctx.daemon.build,
    callerSessionID: 'ghost',
  });

  const spawned = await stray.sendToolCall('atc_session_spawn', { cwd: ctx.home, name: 'stray' });

  expect(spawned.isError).toBeUndefined();
  expect(spawned.text).toInclude('"name": "stray"');
  expect(spawned.text).not.toInclude('"parent"');
});

import { expect, onTestFinished, test } from 'bun:test';
import { parseConfig } from '@atc/config';
import { buildStubHarnessPlugins } from '@atc/config/test-utils/build-stub-harness-plugins';
import { toTimerClock } from '@atc/core';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { KEYS } from '@atc/core/test-utils/keys';
import { buildMockListedAgent } from '@atc/protocol/test-utils/build-mock-listed-agent';
import { resolveHomeDir } from '@atcx/contract/light';
import { createActor } from 'xstate';
import type { DaemonName } from '../fleet/session-key';
import { buildStubDaemonRequests } from '../test-utils/build-stub-daemon-requests';
import { buildStubPickerHost } from '../test-utils/build-stub-picker-host';
import { createPickerMachine } from './create-picker-machine';

function setupTest() {
  const host = buildStubPickerHost();
  const daemon = buildStubDaemonRequests({ countReactions: host.countReactions });
  const clock = buildStubClock(1_000_000_000);

  const machine = createPickerMachine({
    primaryDaemon: null,
    upDaemons: () => [null],
    sendRequest: (
      _daemon: DaemonName,
      method: string,
      params?: Readonly<Record<string, unknown>>,
    ) => daemon.sendRequest(method, params),
    ptyRows: () => 24,
    getLastUsedAgent: () => 'claude',
    isLeaderKey: (buf: Buffer) => buf.toString() === KEYS.ctrlRightBracket,
    scheduleStatus: host.scheduleStatus,
    showBase: host.showBase,
    attach: host.attach,
    toMirrorSession: () => null,
    upsertMirror: () => {},
    write: () => {},
    cwd: '/srv/atc-picker-machine/client',
    home: resolveHomeDir(),
    readConfig: () => parseConfig(buildStubHarnessPlugins(), {}),
    keymap: 'standard' as const,
    onDropAnswer: host.onDropAnswer,
    clock,
  });

  const actor = createActor(machine, { clock: toTimerClock(clock) });

  onTestFinished(() => {
    actor.stop();
  });

  actor.start();

  return { actor, daemon, dropped: host.dropped };
}

test('it takes the agent list of a request whose flow is still open', async () => {
  const ctx = setupTest();

  ctx.actor.send({ type: 'OPEN', resume: false });

  await ctx.daemon.answer('agents.list', {
    agents: [
      buildMockListedAgent({ id: 'claude', installed: true, capabilities: { spawn: true } }),
    ],
    targets: [
      {
        id: 'local',
        provider: 'local-pty',
        available: true,
        default: true,
        capabilities: { transfer: true, run: true },
      },
    ],
    sources: [{ id: 'fake', label: 'fake repository', kind: 'git' }],
  });

  expect(ctx.actor.getSnapshot().context.step).toBe('list');
  expect(ctx.dropped).toStrictEqual([]);
});

test('it drops the agent list that settles after a stop cancels its request', async () => {
  const ctx = setupTest();

  ctx.actor.send({ type: 'OPEN', resume: false });
  ctx.actor.send({ type: 'STOP' });

  await ctx.daemon.answer('agents.list', {
    agents: [
      buildMockListedAgent({ id: 'claude', installed: true, capabilities: { spawn: true } }),
    ],
    targets: [
      {
        id: 'local',
        provider: 'local-pty',
        available: true,
        default: true,
        capabilities: { transfer: true, run: true },
      },
    ],
    sources: [{ id: 'fake', label: 'fake repository', kind: 'git' }],
  });

  expect(ctx.actor.getSnapshot().context.step).toBe('agent');
  expect(ctx.dropped).toStrictEqual(['agent list']);
  expect(ctx.daemon.collectSent('sources.list')).toStrictEqual([]);
});

test('it drops the agent list of an earlier open after the picker opens again', async () => {
  const ctx = setupTest();

  ctx.actor.send({ type: 'OPEN', resume: false });
  ctx.actor.send({ type: 'OPEN', resume: false });

  await ctx.daemon.answerOldest('agents.list', {
    agents: [
      buildMockListedAgent({ id: 'claude', installed: true, capabilities: { spawn: true } }),
    ],
    targets: [
      {
        id: 'local',
        provider: 'local-pty',
        available: true,
        default: true,
        capabilities: { transfer: true, run: true },
      },
    ],
    sources: [{ id: 'fake', label: 'fake repository', kind: 'git' }],
  });

  expect(ctx.daemon.collectSent('agents.list')).toHaveLength(2);
  expect(ctx.actor.getSnapshot().context.step).toBe('agent');
  expect(ctx.dropped).toStrictEqual(['agent list']);
});

test('it drops the git listing that settles after a close stops its source', async () => {
  const ctx = setupTest();

  ctx.actor.send({ type: 'OPEN', resume: false });

  await ctx.daemon.answer('agents.list', {
    agents: [
      buildMockListedAgent({ id: 'claude', installed: true, capabilities: { spawn: true } }),
    ],
    targets: [
      {
        id: 'local',
        provider: 'local-pty',
        available: true,
        default: true,
        capabilities: { transfer: true, run: true },
      },
    ],
    sources: [{ id: 'fake', label: 'fake repository', kind: 'git' }],
  });

  ctx.actor.send({ type: 'CLOSE' });

  await ctx.daemon.answer('sources.list', {
    source: 'fake',
    scope: null,
    candidates: [{ label: 'app', pick: { kind: 'git', url: 'https://example.com/app.git' } }],
  });

  expect(ctx.actor.getSnapshot().value).toBe('closed');
  expect(ctx.dropped).toStrictEqual(['listing']);
});

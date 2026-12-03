import { expect, test } from 'bun:test';
import { toAgentSessionID } from '@atcx/contract';
import { buildClaudeLogSpec } from './build-claude-log-spec';

function setupTest() {
  return {
    id: toAgentSessionID('c7a1e2f4-5b6d-4e8f-9a0b-1c2d3e4f5a6b'),
    spec: buildClaudeLogSpec(() => '/home/pat/.claude'),
  };
}

test('it keeps the logs of a local session under the configured home', () => {
  const ctx = setupTest();

  expect(
    ctx.spec.resolveHome({ isRemote: false, agentHome: undefined, guestSessionDirectory: null }),
  ).toBe('/home/pat/.claude');
});

test('it keeps the logs of a remote session in the config folder atc made for it', () => {
  const ctx = setupTest();

  expect(
    ctx.spec.resolveHome({
      isRemote: true,
      agentHome: undefined,
      guestSessionDirectory: '/srv/atc/sessions/s-1',
    }),
  ).toBe('/srv/atc/sessions/s-1/claude-config');
});

test('it keeps the logs of a remote session in the config folder atc made, whatever home the host reported', () => {
  const ctx = setupTest();

  expect(
    ctx.spec.resolveHome({
      isRemote: true,
      agentHome: '/home/guest/.claude',
      guestSessionDirectory: '/srv/atc/sessions/s-1',
    }),
  ).toBe('/srv/atc/sessions/s-1/claude-config');
});

test('it cannot place the logs of a remote session whose folder is unknown', () => {
  const ctx = setupTest();

  expect(
    ctx.spec.resolveHome({ isRemote: true, agentHome: undefined, guestSessionDirectory: null }),
  ).toBeNull();
});

test('it takes only the log named for the session id as the main log', () => {
  const ctx = setupTest();

  expect([
    ctx.spec.isMainLog(`${ctx.id}.jsonl`, ctx.id),
    ctx.spec.isMainLog(`other-${ctx.id}.jsonl`, ctx.id),
    ctx.spec.isMainLog(`${ctx.id}.jsonl.bak`, ctx.id),
  ]).toStrictEqual([true, false, false]);
});

test.each([
  ['a subagent log', 'subagents/agent-a1.jsonl', true],
  ['a subagent note', 'subagents/agent-a1.meta.json', false],
  ['a subagent file that is not a log', 'subagents/settings.json', false],
  ['a file one folder below the subagents', 'subagents/x/credentials.json', false],
  ['a tool result named for a credential', 'tool-results/auth.json', false],
  ['a tool result named for a config', 'tool-results/config.toml', false],
  ['a tool result named for settings', 'tool-results/settings.json', false],
  ['a tool result with an odd extension', 'tool-results/out-1.sh', false],
  ['a tool result named for a key', 'tool-results/api-key.json', false],
  ['a tool result named for a word', 'tool-results/notes.json', false],
  ['a tool result named for a call', 'tool-results/toolu_01XkAb9.txt', true],
  ['a tool result the agent saved as JSON', 'tool-results/b91ii7g6k.json', true],
  ['a file of another folder', 'skill-gate/state.json', false],
  ['a file in the sibling folder itself', 'notes.txt', false],
  ['a name that climbs out', 'subagents/../auth.json', false],
  ['a hidden file', 'tool-results/.secret', false],
])('it allows %s: %s', (_label, name, allowed) => {
  const ctx = setupTest();

  expect(ctx.spec.isSiblingLog(name)).toBe(allowed);
});

test.each([
  ['the main log', 'sess-1.jsonl', 'main'],
  ['a subagent log', 'sess-1/subagents/agent-a1.jsonl', 'agent-a1'],
  ['a subagent note', 'sess-1/subagents/agent-a1.meta.json', null],
  ['a tool result', 'sess-1/tool-results/out-1.txt', null],
])('it names the thread of %s', (_label, name, thread) => {
  const ctx = setupTest();

  expect(ctx.spec.findThread(name, 'sess-1.jsonl')).toBe(thread);
});

test.each([
  ['a Bedrock call', 'tool-results/toolu_bdrk_01AbCdEfGh.json', true],
  ['a Bedrock call whose id spells a key', 'tool-results/toolu_bdrk_01KeYabc.txt', true],
  ['a call with a path in it', 'tool-results/toolu_bdrk_01/../x.json', false],
])('it allows the tool result of %s: %s', (_label, name, allowed) => {
  const ctx = setupTest();

  expect(ctx.spec.isSiblingLog(name)).toBe(allowed);
});

test('it finds the stored result that a persisted preview names', () => {
  const ctx = setupTest();

  const text = [
    '<persisted-output>',
    'Output too large (182.9KB). Full output saved to:',
    '/home/pat/.claude/projects/-work/sess-1/tool-results/toolu_bdrk_01AbC.json',
    '',
    'Preview (first 2KB):',
    '[',
  ].join('\n');

  expect(ctx.spec.findStoredOutput?.(text)).toBe('tool-results/toolu_bdrk_01AbC.json');
});

test.each([
  ['plain text', 'the build passed'],
  [
    'a preview of a file outside the tool results',
    '<persisted-output>\nOutput too large (1MB). Full output saved to:\n/home/pat/.claude/.credentials.json\n',
  ],
  [
    'a preview of a name the log does not allow',
    '<persisted-output>\nOutput too large (1MB). Full output saved to:\n/x/tool-results/auth.json\n',
  ],
])('it finds no stored result in %s', (_label, text) => {
  const ctx = setupTest();

  expect(ctx.spec.findStoredOutput?.(text)).toBeNull();
});

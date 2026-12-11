import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildMockTurnRequest } from '@atc/plugin-api/test-utils/build-mock-turn-request';
import { toSessionID } from '@atcx/contract';
import { createTempDir } from '@zgeoff/testing/fs';
import { planPiTurn } from './plan-pi-turn';

function setupTest() {
  return {
    planTurn: (request: Parameters<typeof planPiTurn>[0], apiKeyHelper: string | null = null) =>
      planPiTurn(request, {
        atcArgv: ['/opt/atc/bin/atc'],
        args: ['notes'],
        env: { PI_LOG: 'debug' },
        apiKeyHelper,
      }),
  };
}

test("it runs the pi host under atc's own command, with the turn's identity in its env", () => {
  const ctx = setupTest();

  const plan = ctx.planTurn(
    buildMockTurnRequest({
      session: toSessionID('s_notes'),
      turn: 3,
      turnToken: 'token-3',
      model: 'anthropic/claude-opus-5-5',
      effort: 'high',
      prompt: 'Count the notes.',
    }),
    '~/.local/bin/claude-token',
  );

  expect(plan).toStrictEqual({
    bin: '/opt/atc/bin/atc',
    args: ['pi-host', 'notes'],
    env: {
      PI_LOG: 'debug',
      ATC_PI_SESSION: 's_notes',
      ATC_PI_TURN: '3',
      ATC_PI_TOKEN: 'token-3',
      ATC_PI_KEY_HELPER: '~/.local/bin/claude-token',
    },
    stdin: `${JSON.stringify({
      prompt: 'Count the notes.',
      model: 'anthropic/claude-opus-5-5',
      thinking: 'high',
      tools: ['read', 'write', 'edit', 'bash'],
      skills: [],
      outputSchema: null,
      abortUnfinished: false,
    })}\n`,
    files: {},
  });
});

test("it runs the pi host under the guest's atc on a remote target, with the broker's placeholders in place of the key helper", () => {
  const ctx = setupTest();

  const plan = ctx.planTurn(
    buildMockTurnRequest({
      session: toSessionID('s_notes'),
      turn: 3,
      turnToken: 'token-3',
      model: 'anthropic/claude-opus-5-5',
      guest: {
        atc: '/scratch/atc/bin/atc',
        directory: '/scratch/atc/sessions/s_notes',
        auth: {
          revision: 1,
          env: { ANTHROPIC_OAUTH_TOKEN: 'sk-ant-oat01-broker-placeholder' },
          profileEnv: { NOTES_REGION: 'eu' },
        },
      },
    }),
    '~/.local/bin/claude-token',
  );

  expect({ bin: plan.bin, args: plan.args, env: plan.env }).toStrictEqual({
    bin: '/scratch/atc/bin/atc',
    args: ['pi-host', 'notes'],
    env: {
      PI_LOG: 'debug',
      NOTES_REGION: 'eu',
      ANTHROPIC_OAUTH_TOKEN: 'sk-ant-oat01-broker-placeholder',
      ATC_PI_SESSION: 's_notes',
      ATC_PI_TURN: '3',
      ATC_PI_TOKEN: 'token-3',
    },
  });
});

test('it refuses a remote turn whose guest has no atc', () => {
  const ctx = setupTest();

  expect(() =>
    ctx.planTurn(
      buildMockTurnRequest({
        model: 'anthropic/claude-opus-5-5',
        guest: { atc: null, directory: '/scratch/atc/sessions/s_notes' },
      }),
    ),
  ).toThrow(expect.objectContaining({ code: 'unsupported_operation' }));
});

test('it asks the host to abort the run a stopped turn left', () => {
  const ctx = setupTest();

  const plan = ctx.planTurn(
    buildMockTurnRequest({ model: 'anthropic/claude-opus-5-5', previousFailure: 'stopped' }),
  );

  expect(JSON.parse(plan.stdin)).toMatchObject({ abortUnfinished: true });
});

test('it resumes the run a lost turn left', () => {
  const ctx = setupTest();

  const plan = ctx.planTurn(
    buildMockTurnRequest({ model: 'anthropic/claude-opus-5-5', previousFailure: 'process_lost' }),
  );

  expect(JSON.parse(plan.stdin)).toMatchObject({ abortUnfinished: false });
});

test("it copies the session's skills into its folder and points the host at them", () => {
  const ctx = setupTest();
  const skill = join(createTempDir('atc-pi-skill-').path, 'release-notes');

  mkdirSync(skill);
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: release-notes\n---\nWrite the notes.\n');

  const plan = ctx.planTurn(
    buildMockTurnRequest({
      model: 'anthropic/claude-opus-5-5',
      directory: '/state/sessions/s_notes',
      skills: [skill],
    }),
  );

  const input: unknown = JSON.parse(plan.stdin);

  expect({ files: Object.keys(plan.files), input }).toMatchObject({
    files: ['atc-skills/skills/release-notes/SKILL.md'],
    input: { skills: ['/state/sessions/s_notes/atc-skills/skills'] },
  });
});

test('it refuses a turn with no model', () => {
  const ctx = setupTest();

  expect(() => ctx.planTurn(buildMockTurnRequest())).toThrow(
    expect.objectContaining({ code: 'bad_args' }),
  );
});

test('it refuses an effort that is no pi thinking level', () => {
  const ctx = setupTest();

  expect(() =>
    ctx.planTurn(buildMockTurnRequest({ model: 'anthropic/claude-opus-5-5', effort: 'max' })),
  ).toThrow(expect.objectContaining({ code: 'unsupported_operation' }));
});

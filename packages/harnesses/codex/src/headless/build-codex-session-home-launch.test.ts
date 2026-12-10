import { expect, test } from 'bun:test';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { buildCodexSessionHomeLaunch } from './build-codex-session-home-launch';

function setupTest() {
  const directory = createTempDir('atc-codex-session-home-').path;
  const owner = join(directory, 'owner-codex');

  mkdirSync(owner, { recursive: true });
  writeFileSync(join(owner, 'auth.json'), '{"auth_mode":"chatgpt"}');

  return {
    directory,
    owner,

    // Runs a stand-in for codex that prints the Codex home it was started with.
    runLaunch: async (home: string, env: Record<string, string>) => {
      const launch = buildCodexSessionHomeLaunch(home, join(directory, 'atc-skills', 'skills'), [
        'sh',
        '-c',
        'printf %s "$CODEX_HOME"',
      ]);

      const ran = Bun.spawn([launch.bin, ...launch.args], { env, stdout: 'pipe' });

      const [stdout, exitCode] = await Promise.all([new Response(ran.stdout).text(), ran.exited]);

      return { exitCode, stdout };
    },
  };
}

test('it starts two sessions under two Codex homes, each linking the sign-in and thread store of the owner that CODEX_HOME names', async () => {
  const ctx = setupTest();
  const first = join(ctx.directory, 'sessions', 's1', 'codex-session-home');
  const second = join(ctx.directory, 'sessions', 's2', 'codex-session-home');
  const env = { PATH: process.env['PATH'] ?? '', CODEX_HOME: ctx.owner };
  const ran = [await ctx.runLaunch(first, env), await ctx.runLaunch(second, env)];

  expect({
    ran,
    links: [first, second].map((home) => [
      readlinkSync(join(home, 'auth.json')),
      readlinkSync(join(home, 'sessions')),
    ]),
  }).toStrictEqual({
    ran: [
      { exitCode: 0, stdout: first },
      { exitCode: 0, stdout: second },
    ],
    links: [
      [join(ctx.owner, 'auth.json'), join(ctx.owner, 'sessions')],
      [join(ctx.owner, 'auth.json'), join(ctx.owner, 'sessions')],
    ],
  });
});

test("it links the owner's home under HOME when no CODEX_HOME is set", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'sessions', 's1', 'codex-session-home');

  await ctx.runLaunch(home, { PATH: process.env['PATH'] ?? '', HOME: ctx.directory });

  expect(readlinkSync(join(home, 'config.toml'))).toBe(
    join(ctx.directory, '.codex', 'config.toml'),
  );
});

test('it starts a later turn of the session under the same home', async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'sessions', 's1', 'codex-session-home');
  const env = { PATH: process.env['PATH'] ?? '', CODEX_HOME: ctx.owner };

  await ctx.runLaunch(home, env);

  const later = await ctx.runLaunch(home, env);

  expect(later).toStrictEqual({ exitCode: 0, stdout: home });
});

test("it makes the owner's thread store and skills folders when the owner's home has none, so Codex can write through the links", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'sessions', 's1', 'codex-session-home');

  await ctx.runLaunch(home, { PATH: process.env['PATH'] ?? '', CODEX_HOME: ctx.owner });

  mkdirSync(join(home, 'sessions', '2026', '12', '10'), { recursive: true });

  expect(
    ['sessions', 'skills'].map((name) => statSync(join(ctx.owner, name)).isDirectory()),
  ).toStrictEqual([true, true]);
});

test("it links the owner's hooks file, so a turn runs the hooks a brokered guest seeded", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'sessions', 's1', 'codex-session-home');

  writeFileSync(join(ctx.owner, 'hooks.json'), '{"hooks":{}}');

  await ctx.runLaunch(home, { PATH: process.env['PATH'] ?? '', CODEX_HOME: ctx.owner });

  expect(readFileSync(join(home, 'hooks.json'), 'utf8')).toBe('{"hooks":{}}');
});

test("it links each of the owner's profile files, so a turn's --profile finds its file", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'sessions', 's1', 'codex-session-home');

  writeFileSync(join(ctx.owner, 'offline.config.toml'), 'model = "gpt-a"\n');
  writeFileSync(join(ctx.owner, 'review.config.toml'), 'model = "gpt-b"\n');

  await ctx.runLaunch(home, { PATH: process.env['PATH'] ?? '', CODEX_HOME: ctx.owner });

  expect([
    readlinkSync(join(home, 'offline.config.toml')),
    readlinkSync(join(home, 'review.config.toml')),
  ]).toStrictEqual([join(ctx.owner, 'offline.config.toml'), join(ctx.owner, 'review.config.toml')]);
});

test("it links the session's skills and the owner's into a skills folder of the session's own, the session's skill winning a shared name", async () => {
  const ctx = setupTest();
  const home = join(ctx.directory, 'sessions', 's1', 'codex-session-home');

  for (const skill of [
    join(ctx.directory, 'atc-skills', 'skills', 'release-notes'),
    join(ctx.directory, 'atc-skills', 'skills', 'lint-fix'),
    join(ctx.owner, 'skills', 'lint-fix'),
    join(ctx.owner, 'skills', 'changelog'),
  ]) {
    mkdirSync(skill, { recursive: true });
  }

  await ctx.runLaunch(home, { PATH: process.env['PATH'] ?? '', CODEX_HOME: ctx.owner });

  expect({
    links: ['release-notes', 'lint-fix', 'changelog'].map((name) =>
      readlinkSync(join(home, 'skills', name)),
    ),
    owner: readdirSync(join(ctx.owner, 'skills')).toSorted(),
  }).toStrictEqual({
    links: [
      join(ctx.directory, 'atc-skills', 'skills', 'release-notes'),
      join(ctx.directory, 'atc-skills', 'skills', 'lint-fix'),
      join(ctx.owner, 'skills', 'changelog'),
    ],
    owner: ['changelog', 'lint-fix'],
  });
});

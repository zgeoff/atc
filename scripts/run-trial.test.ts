import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';

function setupTest() {
  const temporaryDirectory = createTempDir('run-trial-');

  return { directory: temporaryDirectory.path };
}

test('it runs atc from the checkout with the given config minus its remote daemons', async () => {
  const ctx = setupTest();
  const configPath = join(ctx.directory, 'config.json');

  await Bun.write(
    configPath,
    JSON.stringify({ leader: 'ctrl-g', daemons: { far: { url: 'wss://far.example:7070' } } }),
  );

  const ran = await run([
    process.execPath,
    join(import.meta.dir, 'run-trial.ts'),
    '--config',
    configPath,
    '--',
    'config',
    'migrate',
  ]);

  const config: unknown = JSON.parse(ran.stdout);

  expect({ exitCode: ran.exitCode, config }).toStrictEqual({
    exitCode: 0,
    config: { leader: 'ctrl-g', agents: { claude: {}, grok: {}, codex: {} } },
  });
});

test('it runs atc with the config file of the home when no config is given', async () => {
  const ctx = setupTest();

  await Bun.write(
    join(ctx.directory, '.config', 'atc', 'config.json'),
    JSON.stringify({ leader: 'ctrl-g' }),
  );

  const ran = await run(
    [process.execPath, join(import.meta.dir, 'run-trial.ts'), '--', 'config', 'migrate'],
    { env: { HOME: ctx.directory } },
  );

  const config: unknown = JSON.parse(ran.stdout);

  expect({ exitCode: ran.exitCode, config }).toStrictEqual({
    exitCode: 0,
    config: { leader: 'ctrl-g', agents: { claude: {}, grok: {}, codex: {} } },
  });
});

test('it runs atc with an empty config when the home has no config file', async () => {
  const ctx = setupTest();

  const ran = await run(
    [process.execPath, join(import.meta.dir, 'run-trial.ts'), '--', 'config', 'migrate'],
    { env: { HOME: ctx.directory } },
  );

  const config: unknown = JSON.parse(ran.stdout);

  expect({ exitCode: ran.exitCode, config }).toStrictEqual({
    exitCode: 0,
    config: { agents: { claude: {}, grok: {}, codex: {} } },
  });
});

test("it exits with atc's exit code and passes on atc's error", async () => {
  const ran = await run([
    process.execPath,
    join(import.meta.dir, 'run-trial.ts'),
    '--',
    'no-such-command',
  ]);

  expect({
    exitCode: ran.exitCode,
    named: ran.stderr.includes('Command not found: no-such-command'),
  }).toStrictEqual({ exitCode: 1, named: true });
});

test('it refuses a config path that names no file', async () => {
  const ctx = setupTest();

  const ran = await run([
    process.execPath,
    join(import.meta.dir, 'run-trial.ts'),
    '--config',
    join(ctx.directory, 'missing.json'),
  ]);

  expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toStrictEqual({
    exitCode: 1,
    stderr: `run-trial: no config file at ${join(ctx.directory, 'missing.json')}\n`,
  });
});

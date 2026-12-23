import { expect, test } from 'bun:test';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { run } from '@zgeoff/testing/process';
import { z } from 'zod';

async function setupTest() {
  const temporaryDirectory = createTempDir('check-contract-compat-');
  const directory = temporaryDirectory.path;

  const git = (...args: string[]) =>
    run(['git', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd: directory,
    });

  const writeContract = (inputFields: string, eventKinds = "z.object({ ev: z.literal('A') })") =>
    Bun.write(
      join(directory, 'packages/contract/src/index.ts'),
      [
        "import { oc } from '@orpc/contract';",
        "import { z } from 'zod';",
        'export const DAEMON_CONTRACT = {',
        '  session: {',
        `    spawn: oc.input(z.object({ ${inputFields} })).output(z.object({ id: z.string() })),`,
        '  },',
        '};',
        `export const DAEMON_EVENT_SCHEMA = z.discriminatedUnion('ev', [${eventKinds}]);`,
        '',
      ].join('\n'),
    );

  symlinkSync(join(import.meta.dir, '../node_modules'), join(directory, 'node_modules'));

  // The release pins the versions the workspace has installed, so its install reads the cache.
  const workspace: unknown = await Bun.file(join(import.meta.dir, '../package.json')).json();

  const pins = z.object({ '@orpc/contract': z.string(), zod: z.string() });
  const manifest = z.object({ workspaces: z.object({ catalog: pins }) }).parse(workspace);
  const installed = manifest.workspaces.catalog;

  const writeORPCPin = (version: string) =>
    Bun.write(
      join(directory, 'package.json'),
      JSON.stringify({
        workspaces: { catalog: { '@orpc/contract': version, zod: installed.zod } },
      }),
    );

  await writeORPCPin(installed['@orpc/contract']);

  const writeVersion = (version: string) =>
    Bun.write(
      join(directory, 'packages/contract/package.json'),
      JSON.stringify({
        version,
        exports: { '.': './src/index.ts' },
        dependencies: { '@orpc/contract': 'catalog:', zod: 'catalog:' },
      }),
    );

  await writeVersion('1.0.0');

  const writeContractMajor = (major: number) =>
    Bun.write(
      join(directory, 'packages/contract/src/light/index.ts'),
      `export const CONTRACT_MAJOR = ${major};\n`,
    );

  await writeContractMajor(1);
  await git('init', '--quiet');
  await writeContract('cwd: z.string(), name: z.string().optional()');
  await git('add', '-A');
  await git('commit', '--quiet', '-m', 'feat: add the contract');
  await git('tag', '@zgeoff/atc@1.0.0');

  symlinkSync(
    join(import.meta.dir, '../packages/contract/node_modules'),
    join(directory, 'packages/contract/node_modules'),
  );

  const writeCloneMirror = (inputFields: string) =>
    Bun.write(
      join(directory, 'packages/contract/src/clone-mirror/index.ts'),
      [
        "import { oc } from '@orpc/contract';",
        "import { z } from 'zod';",
        `export const cloneMirrorContract = { fetch: oc.input(z.object({ ${inputFields} })).output(z.object({ ok: z.boolean() })) };`,
        '',
      ].join('\n'),
    );

  // `oc.$meta` is a builder method that oRPC 1 has and the workspace's oRPC lacks.
  const writeORPC1Contract = (inputFields: string) =>
    Bun.write(
      join(directory, 'packages/contract/src/index.ts'),
      [
        "import { oc } from '@orpc/contract';",
        "import { z } from 'zod';",
        'const base = oc.$meta({});',
        'export const DAEMON_CONTRACT = {',
        '  session: {',
        `    spawn: base.input(z.object({ ${inputFields} })).output(z.object({ id: z.string() })),`,
        '  },',
        '};',
        "export const DAEMON_EVENT_SCHEMA = z.discriminatedUnion('ev', [z.object({ ev: z.literal('A') })]);",
        '',
      ].join('\n'),
    );

  return {
    writeVersion,
    writeContract,
    writeContractMajor,
    writeORPC1Contract,
    pinORPC1: () => writeORPCPin('1.16.1'),
    pinWorkspaceORPC: () => writeORPCPin(installed['@orpc/contract']),
    writeCloneMirror,
    writeEvent: async (title: string) => {
      const path = join(directory, 'event.json');

      await Bun.write(path, JSON.stringify({ pull_request: { title } }));

      return path;
    },
    tag: (name: string) => git('tag', name),
    commit: async (message: string) => {
      await git('add', '-A');
      await git('commit', '--quiet', '-m', message);
    },
    check: (env: Record<string, string> = {}) =>
      run([process.execPath, join(import.meta.dir, 'check-contract-compat.ts'), directory], {
        env: { ...process.env, PR_TITLE: '', GITHUB_EVENT_PATH: '', ...env },
      }),
  };
}

test('it passes a contract that did not change since the release', async () => {
  const ctx = await setupTest();

  await ctx.writeContract('cwd: z.string(), name: z.string().optional()');
  await ctx.commit('fix: touch nothing');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 0,
    stderr: '',
    stdout: 'check-contract-compat: against @zgeoff/atc@1.0.0, 0 failures\n',
  });
});

test('it passes a breaking release that leaves the contract alone under an unchanged contract major', async () => {
  const ctx = await setupTest();

  await ctx.writeVersion('2.0.0');
  await ctx.commit('feat(config)!: rename a setting');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 0,
    stderr: '',
    stdout: 'check-contract-compat: against @zgeoff/atc@1.0.0, 0 failures\n',
  });
});

test('it checks against the newest full release when a release candidate of it exists', async () => {
  const ctx = await setupTest();

  await ctx.writeContract('cwd: z.string(), name: z.string().optional()');
  await ctx.commit('fix: touch nothing');
  await ctx.tag('@zgeoff/atc@1.1.0-rc.1');
  await ctx.tag('@zgeoff/atc@1.1.0');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 0,
    stderr: '',
    stdout: 'check-contract-compat: against @zgeoff/atc@1.1.0, 0 failures\n',
  });
});

test('it fails a removed field', async () => {
  const ctx = await setupTest();

  await ctx.writeContract('cwd: z.string()');
  await ctx.commit('refactor: drop a field');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 1,
    stdout: 'check-contract-compat: against @zgeoff/atc@1.0.0, 1 failures\n',
    stderr:
      'session.spawn name: input: the field is removed or renamed; keep the old shape, or raise CONTRACT_MAJOR by one in packages/contract/src/light/contract-major.ts\n',
  });
});

test('it fails a new input field that no list holds', async () => {
  const ctx = await setupTest();

  await ctx.writeContract(
    'cwd: z.string(), name: z.string().optional(), region: z.string().optional()',
  );

  await ctx.commit('feat: add a field');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 1,
    stdout: 'check-contract-compat: against @zgeoff/atc@1.0.0, 1 failures\n',
    stderr:
      'session.spawn region: a new input field with neither a FEATURE_INPUT_FIELDS entry nor a harmless-field entry\n',
  });
});

test('it fails a removed field that a commit marks under an unchanged contract major', async () => {
  const ctx = await setupTest();

  await ctx.writeContract('cwd: z.string()');
  await ctx.writeVersion('2.0.0');
  await ctx.commit('feat!: drop a field');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 1,
    stdout: 'check-contract-compat: against @zgeoff/atc@1.0.0, 1 failures\n',
    stderr:
      'session.spawn name: input: the field is removed or renamed; keep the old shape, or raise CONTRACT_MAJOR by one in packages/contract/src/light/contract-major.ts\n',
  });
});

test('it passes a removed field under a raised contract major', async () => {
  const ctx = await setupTest();

  await ctx.writeContract('cwd: z.string()');
  await ctx.writeContractMajor(2);
  await ctx.commit('feat!: drop a field');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 0,
    stderr: '',
    stdout: 'check-contract-compat: against @zgeoff/atc@1.0.0, 0 failures\n',
  });
});

test('it passes a clone mirror break that PR_TITLE marks', async () => {
  const ctx = await setupTest();

  await ctx.writeCloneMirror('url: z.string(), sha: z.string().optional()');
  await ctx.commit('feat: add the clone mirror entry');
  await ctx.tag('@zgeoff/atc@1.1.0');
  await ctx.writeCloneMirror('url: z.string(), sha: z.string()');
  await ctx.commit('refactor: require the sha');

  const checked = await ctx.check({ PR_TITLE: 'feat(contract)!: require the sha' });

  expect(checked).toMatchObject({
    exitCode: 0,
    stderr: '',
    stdout: 'check-contract-compat: against @zgeoff/atc@1.1.0, 0 failures\n',
  });
});

test('it passes a clone mirror break that the pull request title marks in the event payload', async () => {
  const ctx = await setupTest();

  await ctx.writeCloneMirror('url: z.string(), sha: z.string().optional()');
  await ctx.commit('feat: add the clone mirror entry');
  await ctx.tag('@zgeoff/atc@1.1.0');
  await ctx.writeCloneMirror('url: z.string(), sha: z.string()');
  await ctx.commit('refactor: require the sha');

  const eventPath = await ctx.writeEvent('feat(contract)!: require the sha');
  const checked = await ctx.check({ GITHUB_EVENT_PATH: eventPath });

  expect(checked).toMatchObject({
    exitCode: 0,
    stderr: '',
    stdout: 'check-contract-compat: against @zgeoff/atc@1.1.0, 0 failures\n',
  });
});

test('it fails a removed event kind', async () => {
  const ctx = await setupTest();

  await ctx.writeContract(
    'cwd: z.string(), name: z.string().optional()',
    "z.object({ ev: z.literal('B') })",
  );

  await ctx.commit('refactor: swap the event kind');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 1,
    stdout: 'check-contract-compat: against @zgeoff/atc@1.0.0, 1 failures\n',
    stderr:
      'event: answer: the union variant ev="A" is removed; keep the old shape, or raise CONTRACT_MAJOR by one in packages/contract/src/light/contract-major.ts\n',
  });
});

test('it passes a clone mirror entry that the release did not have', async () => {
  const ctx = await setupTest();

  await ctx.writeCloneMirror('url: z.string(), sha: z.string()');
  await ctx.commit('feat: add the clone mirror entry');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 0,
    stderr: '',
    stdout: 'check-contract-compat: against @zgeoff/atc@1.0.0, 0 failures\n',
  });
});

test('it fails a clone mirror input field that became required', async () => {
  const ctx = await setupTest();

  await ctx.writeCloneMirror('url: z.string(), sha: z.string().optional()');
  await ctx.commit('feat: add the clone mirror entry');
  await ctx.tag('@zgeoff/atc@1.1.0');
  await ctx.writeCloneMirror('url: z.string(), sha: z.string()');
  await ctx.commit('refactor: require the sha');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 1,
    stdout: 'check-contract-compat: against @zgeoff/atc@1.1.0, 1 failures\n',
    stderr:
      'clone-mirror:fetch sha: input: the field is required now; keep the old shape, or mark the title with !\n',
  });
});

test('it reads a release built on oRPC 1 with the oRPC that the release pinned', async () => {
  const ctx = await setupTest();

  await ctx.pinORPC1();
  await ctx.writeORPC1Contract('cwd: z.string(), name: z.string().optional()');
  await ctx.commit('build: pin oRPC 1');
  await ctx.tag('@zgeoff/atc@1.1.0');
  await ctx.pinWorkspaceORPC();
  await ctx.writeContract('cwd: z.string(), name: z.string().optional()');
  await ctx.commit('build: pin the oRPC of the workspace');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 0,
    stderr: '',
    stdout: 'check-contract-compat: against @zgeoff/atc@1.1.0, 0 failures\n',
  });
});

test('it fails a field removed since a release built on oRPC 1', async () => {
  const ctx = await setupTest();

  await ctx.pinORPC1();
  await ctx.writeORPC1Contract('cwd: z.string(), name: z.string().optional()');
  await ctx.commit('build: pin oRPC 1');
  await ctx.tag('@zgeoff/atc@1.1.0');
  await ctx.pinWorkspaceORPC();
  await ctx.writeContract('cwd: z.string()');
  await ctx.commit('build: pin the oRPC of the workspace');

  const checked = await ctx.check();

  expect(checked).toMatchObject({
    exitCode: 1,
    stdout: 'check-contract-compat: against @zgeoff/atc@1.1.0, 1 failures\n',
    stderr:
      'session.spawn name: input: the field is removed or renamed; keep the old shape, or raise CONTRACT_MAJOR by one in packages/contract/src/light/contract-major.ts\n',
  });
});

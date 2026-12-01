import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createStubCurl } from '@atc/core/test-utils/create-stub-curl';
import { createStubBin } from '@zgeoff/testing/bin';
import { createTempDir } from '@zgeoff/testing/fs';
import { $ } from 'bun';
import invariant from 'tiny-invariant';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-install-shell-tools-');
  const downloads = join(temporaryDirectory.path, 'downloads');
  const runnerTemp = join(temporaryDirectory.path, 'runner-temp');
  const bin = join(temporaryDirectory.path, 'bin');
  const curlCalls = join(temporaryDirectory.path, 'curl-calls');

  mkdirSync(downloads);
  mkdirSync(runnerTemp);
  createStubCurl(bin, downloads, curlCalls);

  // A PATH that holds the programs the installer runs, and a shasum that
  // prints a SHA-256 digest as the real one does, but no sha256sum, so the
  // installer takes its shasum branch.
  const noSha256sumBin = join(temporaryDirectory.path, 'no-sha256sum-bin');

  mkdirSync(noSha256sumBin);

  for (const program of ['bash', 'env', 'mkdir', 'chmod', 'tar', 'gzip', 'mv', 'cp']) {
    const target = Bun.which(program);

    invariant(target !== null, `${program} is on the PATH of the test`);
    symlinkSync(target, join(noSha256sumBin, program));
  }

  createStubBin(noSha256sumBin, 'shasum', {
    script: `#!/usr/bin/env bash
[ "$1 $2" = "-a 256" ] || exit 2
shift 2
[ "$#" -gt 0 ] || set -- -
exec '${process.execPath.replaceAll("'", String.raw`'\''`)}' -e 'const file = process.argv.at(-1); const bytes = require("node:fs").readFileSync(file === "-" ? 0 : file); console.log(new Bun.CryptoHasher("sha256").update(bytes).digest("hex") + "  " + file)' "$@"
`,
  });

  return {
    directory: temporaryDirectory.path,
    downloads,
    curlCalls,
    runnerTemp,
    githubPath: join(temporaryDirectory.path, 'github-path'),
    path: `${bin}:${process.env['PATH'] ?? ''}`,
    noSha256sumPath: `${noSha256sumBin}:${bin}`,
  };
}

test('it installs both tools and adds their folder to the PATH of later steps', async () => {
  const ctx = setupTest();
  const release = join(ctx.directory, 'shellcheck-v8.0.0');

  writeFileSync(join(ctx.downloads, 'shfmt_v9.0.0_linux_amd64'), 'shfmt bytes');
  mkdirSync(release);
  writeFileSync(join(release, 'shellcheck'), 'shellcheck bytes');

  await $`tar -czf ${join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz')} -C ${ctx.directory} shellcheck-v8.0.0`.quiet();

  const archive = readFileSync(join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz'));

  const result = await $`bash ${join(import.meta.dir, 'install-shell-tools.sh')}`
    .env({
      ...process.env,
      PATH: ctx.path,
      RUNNER_TEMP: ctx.runnerTemp,
      GITHUB_PATH: ctx.githubPath,
      SHFMT_VERSION: 'v9.0.0',
      SHFMT_SHA256: new Bun.CryptoHasher('sha256').update('shfmt bytes').digest('hex'),
      SHELLCHECK_VERSION: 'v8.0.0',
      SHELLCHECK_SHA256: new Bun.CryptoHasher('sha256').update(archive).digest('hex'),
    })
    .nothrow()
    .quiet();

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    shfmt: readFileSync(join(ctx.runnerTemp, 'shell-tools', 'shfmt'), 'utf8'),
    shellcheck: readFileSync(join(ctx.runnerTemp, 'shell-tools', 'shellcheck'), 'utf8'),
    githubPath: readFileSync(ctx.githubPath, 'utf8'),
  }).toStrictEqual({
    exitCode: 0,
    stderr: '',
    shfmt: 'shfmt bytes',
    shellcheck: 'shellcheck bytes',
    githubPath: `${join(ctx.runnerTemp, 'shell-tools')}\n`,
  });
});

test('it installs both tools when the download path holds a backslash', async () => {
  const ctx = setupTest();
  const runnerTemp = join(ctx.directory, String.raw`runner\temp`);
  const release = join(ctx.directory, 'shellcheck-v8.0.0');

  mkdirSync(runnerTemp);
  writeFileSync(join(ctx.downloads, 'shfmt_v9.0.0_linux_amd64'), 'shfmt bytes');
  mkdirSync(release);
  writeFileSync(join(release, 'shellcheck'), 'shellcheck bytes');

  await $`tar -czf ${join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz')} -C ${ctx.directory} shellcheck-v8.0.0`.quiet();

  const archive = readFileSync(join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz'));

  const result = await $`bash ${join(import.meta.dir, 'install-shell-tools.sh')}`
    .env({
      ...process.env,
      PATH: ctx.path,
      RUNNER_TEMP: runnerTemp,
      GITHUB_PATH: ctx.githubPath,
      SHFMT_VERSION: 'v9.0.0',
      SHFMT_SHA256: new Bun.CryptoHasher('sha256').update('shfmt bytes').digest('hex'),
      SHELLCHECK_VERSION: 'v8.0.0',
      SHELLCHECK_SHA256: new Bun.CryptoHasher('sha256').update(archive).digest('hex'),
    })
    .nothrow()
    .quiet();

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    shfmt: readFileSync(join(runnerTemp, 'shell-tools', 'shfmt'), 'utf8'),
    githubPath: readFileSync(ctx.githubPath, 'utf8'),
  }).toStrictEqual({
    exitCode: 0,
    stderr: '',
    shfmt: 'shfmt bytes',
    githubPath: `${join(runnerTemp, 'shell-tools')}\n`,
  });
});

test('it asks curl to retry each download', async () => {
  const ctx = setupTest();
  const release = join(ctx.directory, 'shellcheck-v8.0.0');

  writeFileSync(join(ctx.downloads, 'shfmt_v9.0.0_linux_amd64'), 'shfmt bytes');
  mkdirSync(release);
  writeFileSync(join(release, 'shellcheck'), 'shellcheck bytes');

  await $`tar -czf ${join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz')} -C ${ctx.directory} shellcheck-v8.0.0`.quiet();

  const archive = readFileSync(join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz'));

  const result = await $`bash ${join(import.meta.dir, 'install-shell-tools.sh')}`
    .env({
      ...process.env,
      PATH: ctx.path,
      RUNNER_TEMP: ctx.runnerTemp,
      GITHUB_PATH: ctx.githubPath,
      SHFMT_VERSION: 'v9.0.0',
      SHFMT_SHA256: new Bun.CryptoHasher('sha256').update('shfmt bytes').digest('hex'),
      SHELLCHECK_VERSION: 'v8.0.0',
      SHELLCHECK_SHA256: new Bun.CryptoHasher('sha256').update(archive).digest('hex'),
    })
    .nothrow()
    .quiet();

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    curlCalls: readFileSync(ctx.curlCalls, 'utf8').trimEnd().split('\n'),
  }).toStrictEqual({
    exitCode: 0,
    stderr: '',
    curlCalls: [
      `-fsSL --retry 3 --retry-all-errors -o ${join(ctx.runnerTemp, 'shell-tools', 'shfmt')} https://github.com/mvdan/sh/releases/download/v9.0.0/shfmt_v9.0.0_linux_amd64`,
      `-fsSL --retry 3 --retry-all-errors -o ${join(ctx.runnerTemp, 'shellcheck-v8.0.0.linux.x86_64.tar.gz')} https://github.com/koalaman/shellcheck/releases/download/v8.0.0/shellcheck-v8.0.0.linux.x86_64.tar.gz`,
    ],
  });
});

test('it fails and adds nothing to the PATH when a download differs from its hash', async () => {
  const ctx = setupTest();

  const expected = new Bun.CryptoHasher('sha256').update('shfmt bytes').digest('hex');
  const actual = new Bun.CryptoHasher('sha256').update('tampered bytes').digest('hex');

  writeFileSync(join(ctx.downloads, 'shfmt_v9.0.0_linux_amd64'), 'tampered bytes');

  const result = await $`bash ${join(import.meta.dir, 'install-shell-tools.sh')}`
    .env({
      ...process.env,
      PATH: ctx.path,
      RUNNER_TEMP: ctx.runnerTemp,
      GITHUB_PATH: ctx.githubPath,
      SHFMT_VERSION: 'v9.0.0',
      SHFMT_SHA256: expected,
      SHELLCHECK_VERSION: 'v8.0.0',
      SHELLCHECK_SHA256: '0',
    })
    .nothrow()
    .quiet();

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    githubPathExists: existsSync(ctx.githubPath),
  }).toStrictEqual({
    exitCode: 1,
    stderr: `install-shell-tools: ${join(ctx.runnerTemp, 'shell-tools', 'shfmt')} has sha256 ${actual}, expected ${expected}\n`,
    githubPathExists: false,
  });
});

test('it fails and adds nothing to the PATH when the archive differs from its hash', async () => {
  const ctx = setupTest();
  const release = join(ctx.directory, 'shellcheck-v8.0.0');

  writeFileSync(join(ctx.downloads, 'shfmt_v9.0.0_linux_amd64'), 'shfmt bytes');
  mkdirSync(release);
  writeFileSync(join(release, 'shellcheck'), 'shellcheck bytes');

  await $`tar -czf ${join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz')} -C ${ctx.directory} shellcheck-v8.0.0`.quiet();

  const archive = readFileSync(join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz'));

  const result = await $`bash ${join(import.meta.dir, 'install-shell-tools.sh')}`
    .env({
      ...process.env,
      PATH: ctx.path,
      RUNNER_TEMP: ctx.runnerTemp,
      GITHUB_PATH: ctx.githubPath,
      SHFMT_VERSION: 'v9.0.0',
      SHFMT_SHA256: new Bun.CryptoHasher('sha256').update('shfmt bytes').digest('hex'),
      SHELLCHECK_VERSION: 'v8.0.0',
      SHELLCHECK_SHA256: new Bun.CryptoHasher('sha256').update('other archive').digest('hex'),
    })
    .nothrow()
    .quiet();

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    githubPathExists: existsSync(ctx.githubPath),
  }).toStrictEqual({
    exitCode: 1,
    stderr: `install-shell-tools: ${join(ctx.runnerTemp, 'shellcheck-v8.0.0.linux.x86_64.tar.gz')} has sha256 ${new Bun.CryptoHasher('sha256').update(archive).digest('hex')}, expected ${new Bun.CryptoHasher('sha256').update('other archive').digest('hex')}\n`,
    githubPathExists: false,
  });
});

test('it fails and adds nothing to the PATH when a download fails', async () => {
  const ctx = setupTest();

  const result = await $`bash ${join(import.meta.dir, 'install-shell-tools.sh')}`
    .env({
      ...process.env,
      PATH: ctx.path,
      RUNNER_TEMP: ctx.runnerTemp,
      GITHUB_PATH: ctx.githubPath,
      SHFMT_VERSION: 'v9.0.0',
      SHFMT_SHA256: new Bun.CryptoHasher('sha256').update('shfmt bytes').digest('hex'),
      SHELLCHECK_VERSION: 'v8.0.0',
      SHELLCHECK_SHA256: '0',
    })
    .nothrow()
    .quiet();

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    githubPathExists: existsSync(ctx.githubPath),
  }).toStrictEqual({
    exitCode: 22,
    stderr: 'curl: (22) The requested URL returned error: 404\n',
    githubPathExists: false,
  });
});

test('it installs both tools with shasum when sha256sum is missing', async () => {
  const ctx = setupTest();
  const release = join(ctx.directory, 'shellcheck-v8.0.0');

  writeFileSync(join(ctx.downloads, 'shfmt_v9.0.0_linux_amd64'), 'shfmt bytes');
  mkdirSync(release);
  writeFileSync(join(release, 'shellcheck'), 'shellcheck bytes');

  await $`tar -czf ${join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz')} -C ${ctx.directory} shellcheck-v8.0.0`.quiet();

  const archive = readFileSync(join(ctx.downloads, 'shellcheck-v8.0.0.linux.x86_64.tar.gz'));

  const result = await $`bash ${join(import.meta.dir, 'install-shell-tools.sh')}`
    .env({
      ...process.env,
      PATH: ctx.noSha256sumPath,
      RUNNER_TEMP: ctx.runnerTemp,
      GITHUB_PATH: ctx.githubPath,
      SHFMT_VERSION: 'v9.0.0',
      SHFMT_SHA256: new Bun.CryptoHasher('sha256').update('shfmt bytes').digest('hex'),
      SHELLCHECK_VERSION: 'v8.0.0',
      SHELLCHECK_SHA256: new Bun.CryptoHasher('sha256').update(archive).digest('hex'),
    })
    .nothrow()
    .quiet();

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    shfmt: readFileSync(join(ctx.runnerTemp, 'shell-tools', 'shfmt'), 'utf8'),
    shellcheck: readFileSync(join(ctx.runnerTemp, 'shell-tools', 'shellcheck'), 'utf8'),
    githubPath: readFileSync(ctx.githubPath, 'utf8'),
  }).toStrictEqual({
    exitCode: 0,
    stderr: '',
    shfmt: 'shfmt bytes',
    shellcheck: 'shellcheck bytes',
    githubPath: `${join(ctx.runnerTemp, 'shell-tools')}\n`,
  });
});

test('it refuses a SHA-1 pin with shasum when sha256sum is missing', async () => {
  const ctx = setupTest();

  const sha1 = new Bun.CryptoHasher('sha1').update('shfmt bytes').digest('hex');
  const sha256 = new Bun.CryptoHasher('sha256').update('shfmt bytes').digest('hex');

  writeFileSync(join(ctx.downloads, 'shfmt_v9.0.0_linux_amd64'), 'shfmt bytes');

  const result = await $`bash ${join(import.meta.dir, 'install-shell-tools.sh')}`
    .env({
      ...process.env,
      PATH: ctx.noSha256sumPath,
      RUNNER_TEMP: ctx.runnerTemp,
      GITHUB_PATH: ctx.githubPath,
      SHFMT_VERSION: 'v9.0.0',
      SHFMT_SHA256: sha1,
      SHELLCHECK_VERSION: 'v8.0.0',
      SHELLCHECK_SHA256: '0',
    })
    .nothrow()
    .quiet();

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    githubPathExists: existsSync(ctx.githubPath),
  }).toStrictEqual({
    exitCode: 1,
    stderr: `install-shell-tools: ${join(ctx.runnerTemp, 'shell-tools', 'shfmt')} has sha256 ${sha256}, expected ${sha1}\n`,
    githubPathExists: false,
  });
});

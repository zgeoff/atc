import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { $ } from 'bun';
import { createStubCurl } from './create-stub-curl';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-stub-curl-');
  const downloads = join(temporaryDirectory.path, 'downloads');

  mkdirSync(downloads);

  return {
    directory: temporaryDirectory.path,
    downloads,
    curl: createStubCurl(join(temporaryDirectory.path, 'bin'), downloads),
  };
}

test('it writes the download named by the last segment of the URL', async () => {
  const ctx = setupTest();
  const out = join(ctx.directory, 'tool');

  writeFileSync(join(ctx.downloads, 'tool_v1_linux'), 'tool bytes');

  const result = await $`${ctx.curl} -fsSL -o ${out} https://example.test/releases/v1/tool_v1_linux`
    .nothrow()
    .quiet();

  expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toStrictEqual({
    exitCode: 0,
    stderr: '',
  });

  expect(readFileSync(out, 'utf8')).toBe('tool bytes');
});

test('it serves downloads and records calls in paths that hold quotes and spaces', async () => {
  const ctx = setupTest();
  const downloads = join(ctx.directory, 'my "down loads"');
  const callsFile = join(ctx.directory, 'my "calls" file');
  const out = join(ctx.directory, 'tool');
  const curl = createStubCurl(join(ctx.directory, "it's bin"), downloads, callsFile);

  mkdirSync(downloads);
  writeFileSync(join(downloads, 'tool_v1_linux'), 'tool bytes');

  const result = await $`${curl} -fsSL -o ${out} https://example.test/tool_v1_linux`
    .nothrow()
    .quiet();

  expect({
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    download: readFileSync(out, 'utf8'),
    calls: readFileSync(callsFile, 'utf8'),
  }).toStrictEqual({
    exitCode: 0,
    stderr: '',
    download: 'tool bytes',
    calls: `-fsSL -o ${out} https://example.test/tool_v1_linux\n`,
  });
});

test('it appends the arguments of each call to the calls file', async () => {
  const ctx = setupTest();
  const callsFile = join(ctx.directory, 'calls');
  const curl = createStubCurl(join(ctx.directory, 'recording-bin'), ctx.downloads, callsFile);

  writeFileSync(join(ctx.downloads, 'tool_v1_linux'), 'tool bytes');

  await $`${curl} -fsSL -o ${join(ctx.directory, 'one')} https://example.test/tool_v1_linux`.quiet();
  await $`${curl} -sS -o ${join(ctx.directory, 'two')} https://example.test/tool_v1_linux`.quiet();

  expect(readFileSync(callsFile, 'utf8')).toBe(
    `-fsSL -o ${join(ctx.directory, 'one')} https://example.test/tool_v1_linux\n` +
      `-sS -o ${join(ctx.directory, 'two')} https://example.test/tool_v1_linux\n`,
  );
});

test('it fails as a 404 does when the downloads folder holds no such file', async () => {
  const ctx = setupTest();

  const result =
    await $`${ctx.curl} -fsSL -o ${join(ctx.directory, 'tool')} https://example.test/missing`
      .nothrow()
      .quiet();

  expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toStrictEqual({
    exitCode: 22,
    stderr: 'curl: (22) The requested URL returned error: 404\n',
  });
});

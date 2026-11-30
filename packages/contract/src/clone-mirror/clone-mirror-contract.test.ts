import { expect, test } from 'bun:test';
import { cloneMirrorContract } from './clone-mirror-contract';

test.each([
  ['a url and a ref', { url: 'https://github.com/example-org/widgets', ref: 'main' }, true],
  [
    'a url, a ref and a sha',
    { url: 'https://github.com/example-org/widgets', ref: 'main', sha: '68f947421' },
    true,
  ],
  ['no ref', { url: 'https://github.com/example-org/widgets' }, false],
])('#cloneMirrorContract.fetch input: %s', async (_label, input, accepted) => {
  const result =
    await cloneMirrorContract.fetch['~orpc'].inputSchema?.['~standard'].validate(input);

  expect(result !== undefined && result.issues === undefined).toBe(accepted);
});

test.each([
  [
    'a source on a branch',
    {
      ok: true,
      url: 'git://169.254.77.1:9418/example-org/widgets.git',
      sha: '68f947421',
      branch: 'main',
    },
    true,
  ],
  [
    'a source on no branch',
    {
      ok: true,
      url: 'git://169.254.77.1:9418/example-org/widgets.git',
      sha: '68f947421',
      branch: null,
    },
    true,
  ],
  ['a refusal', { ok: false, reason: 'the mirror holds no copy of that repo' }, true],
  [
    'neither shape',
    { url: 'git://169.254.77.1:9418/example-org/widgets.git', sha: '68f947421', branch: 'main' },
    false,
  ],
  ['a success that carries a reason', { ok: true, reason: 'no source' }, false],
  [
    'a refusal that carries a url',
    { ok: false, url: 'git://169.254.77.1:9418/example-org/widgets.git' },
    false,
  ],
  [
    'a success with no branch field',
    { ok: true, url: 'git://169.254.77.1:9418/example-org/widgets.git', sha: '68f947421' },
    false,
  ],
])('#cloneMirrorContract.fetch output: %s', async (_label, output, accepted) => {
  const result =
    await cloneMirrorContract.fetch['~orpc'].outputSchema?.['~standard'].validate(output);

  expect(result !== undefined && result.issues === undefined).toBe(accepted);
});

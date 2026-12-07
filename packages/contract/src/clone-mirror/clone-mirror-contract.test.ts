import { expect, test } from 'bun:test';
import { cloneMirrorContract } from './clone-mirror-contract';

test.each([
  ['a url and a ref', { url: 'https://github.com/example-org/widgets', ref: 'main' }],
  [
    'a url, a ref and a sha',
    { url: 'https://github.com/example-org/widgets', ref: 'main', sha: '68f947421' },
  ],
])('#cloneMirrorContract.fetch input: %s', async (_label, input) => {
  const result =
    await cloneMirrorContract.fetch['~orpc'].inputSchemas?.[0]?.['~standard'].validate(input);

  expect(result).toStrictEqual({ value: input });
});

test.each([
  ['no ref', { url: 'https://github.com/example-org/widgets' }, 'ref'],
  ['no url', { ref: 'main' }, 'url'],
  [
    'a sha that is no string',
    { url: 'https://github.com/example-org/widgets', ref: 'main', sha: 7 },
    'sha',
  ],
])('#cloneMirrorContract.fetch input rejects: %s', async (_label, input, field) => {
  const result =
    await cloneMirrorContract.fetch['~orpc'].inputSchemas?.[0]?.['~standard'].validate(input);

  expect(result).toMatchObject({ issues: [{ path: [field] }] });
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
  ],
  [
    'a source on no branch',
    {
      ok: true,
      url: 'git://169.254.77.1:9418/example-org/widgets.git',
      sha: '68f947421',
      branch: null,
    },
  ],
  ['a refusal', { ok: false, reason: 'the mirror holds no copy of that repo' }],
])('#cloneMirrorContract.fetch output: %s', async (_label, output) => {
  const result: unknown =
    await cloneMirrorContract.fetch['~orpc'].outputSchemas?.[0]?.['~standard'].validate(output);

  expect(result).toStrictEqual({ value: output });
});

test.each<[string, unknown, string[][]]>([
  [
    'neither shape',
    { url: 'git://169.254.77.1:9418/example-org/widgets.git', sha: '68f947421', branch: 'main' },
    [['ok']],
  ],
  [
    'a success that carries a reason',
    { ok: true, reason: 'no source' },
    [['url'], ['sha'], ['branch']],
  ],
  [
    'a refusal that carries a url',
    { ok: false, url: 'git://169.254.77.1:9418/x.git' },
    [['reason']],
  ],
  [
    'a success with no sha',
    { ok: true, url: 'git://169.254.77.1:9418/example-org/widgets.git', branch: 'main' },
    [['sha']],
  ],
  [
    'a success with no branch field',
    { ok: true, url: 'git://169.254.77.1:9418/example-org/widgets.git', sha: '68f947421' },
    [['branch']],
  ],
])('#cloneMirrorContract.fetch output rejects: %s', async (_label, output, paths) => {
  const result =
    await cloneMirrorContract.fetch['~orpc'].outputSchemas?.[0]?.['~standard'].validate(output);

  expect(result).toMatchObject({ issues: paths.map((path) => ({ path })) });
});

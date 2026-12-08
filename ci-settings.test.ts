import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

// ci:test is the unit suite inside the canary test home, and ci:bridges runs the bridge checks
// against the pinned CLIs; no other entry runs either one
test('it lists the unit suite and the bridge checks in .github/ci.yml', async () => {
  const settingsText = await Bun.file(join(import.meta.dir, '.github/ci.yml')).text();

  const settings = z.object({ scripts: z.array(z.string()) }).parse(parse(settingsText));

  expect(
    ['ci:test', 'ci:bridges'].filter((name) => !settings.scripts.includes(name)),
  ).toStrictEqual([]);
});

test('it hands the release the binaries artifact and the digest of the checksum file that the binaries job outputs', async () => {
  const binariesText = await Bun.file(
    join(import.meta.dir, '.github/workflows/binaries.yml'),
  ).text();

  const mainText = await Bun.file(join(import.meta.dir, '.github/workflows/main.yml')).text();

  const digestOutput = { value: `\${{ jobs.build.outputs.sha256sums }}` };
  const digest = `\${{ needs.binaries.outputs.sha256sums }}`;

  const uploadStep = expect.objectContaining({
    with: expect.objectContaining({ name: `binaries-\${{ github.sha }}` }),
  });

  const formulaStep = expect.objectContaining({
    run: 'bun run --silent ci:formula-update',
    env: expect.objectContaining({
      BINARIES_SHA256SUMS: digest,
      VERSION: `\${{ needs.release-assets.outputs.version }}`,
    }),
  });

  expect(parse(binariesText)).toMatchObject({
    on: { workflow_call: { outputs: { sha256sums: digestOutput } } },
    jobs: {
      build: {
        outputs: { sha256sums: `\${{ steps.build.outputs.sha256sums }}` },
        steps: expect.arrayContaining([uploadStep]),
      },
    },
  });

  expect(parse(mainText)).toMatchObject({
    jobs: {
      'release-assets': {
        with: {
          artifact: `binaries-\${{ github.sha }}`,
          'sums-sha256': digest,
          'tag-match': '@zgeoff/atc@[0-9]*.[0-9]*.[0-9]*',
        },
      },
      'homebrew-formula': { steps: expect.arrayContaining([formulaStep]) },
    },
  });
});

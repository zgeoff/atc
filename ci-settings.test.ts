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

test('it hands the release the digest of the checksum file that the binaries job outputs', async () => {
  const binariesText = await Bun.file(
    join(import.meta.dir, '.github/workflows/binaries.yml'),
  ).text();

  const mainText = await Bun.file(join(import.meta.dir, '.github/workflows/main.yml')).text();

  const digestOutput = { value: `\${{ jobs.build.outputs.sha256sums }}` };

  const uploadStep = expect.objectContaining({
    run: 'bun run --silent ci:release-upload',
    env: expect.objectContaining({
      BINARIES_SHA256SUMS: `\${{ needs.binaries.outputs.sha256sums }}`,
    }),
  });

  expect(parse(binariesText)).toMatchObject({
    on: { workflow_call: { outputs: { sha256sums: digestOutput } } },
    jobs: { build: { outputs: { sha256sums: `\${{ steps.build.outputs.sha256sums }}` } } },
  });

  expect(parse(mainText)).toMatchObject({
    jobs: { 'ship-release': { steps: expect.arrayContaining([uploadStep]) } },
  });
});

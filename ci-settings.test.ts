import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';

async function setupTest() {
  const settingsText = await Bun.file(join(import.meta.dir, '.github/ci.yml')).text();
  const workflowText = await Bun.file(join(import.meta.dir, '.github/workflows/main.yml')).text();
  const manifest: unknown = await Bun.file(join(import.meta.dir, 'package.json')).json();

  const settings = z
    .object({ scripts: z.array(z.string()), 'slow-tests': z.record(z.string(), z.unknown()) })
    .parse(parse(settingsText));

  const packageScripts = z.object({ scripts: z.record(z.string(), z.string()) }).parse(manifest);
  const oneNeed = z.string().transform((need) => [need]);
  const manyNeeds = z.array(z.string());

  const job = z.object({
    needs: z.union([oneNeed, manyNeeds]).default([]),
    if: z.string().default(''),
  });

  const jobsByID = z.record(z.string(), job);
  const workflow = z.object({ jobs: jobsByID }).parse(parse(workflowText));

  const jobs = Object.entries(workflow.jobs).map(([id, definition]) => ({
    id,
    condition: definition.if.replaceAll(/\s+/gu, ''),
    needs: definition.needs,
  }));

  // the jobs that ship: `release`, and each job that needs it
  const releaseJobs = jobs.filter(
    (entry) => entry.id === 'release' || entry.needs.includes('release'),
  );

  const testJobs = jobs.filter((entry) => !releaseJobs.includes(entry));

  return {
    listed: settings.scripts,
    slowTests: Object.keys(settings['slow-tests']),
    scriptNames: Object.keys(packageScripts.scripts),
    releaseJobs,
    testJobs,
  };
}

test('it lists in .github/ci.yml only scripts that package.json holds', async () => {
  const ctx = await setupTest();

  expect(ctx.listed.filter((name) => !ctx.scriptNames.includes(name))).toStrictEqual([]);
});

// ci:test is the unit suite inside the canary test home, and ci:bridges runs the bridge checks
// against the pinned CLIs; no other entry runs either one
test('it lists the unit suite and the bridge checks in .github/ci.yml', async () => {
  const ctx = await setupTest();

  expect(['ci:test', 'ci:bridges'].filter((name) => !ctx.listed.includes(name))).toStrictEqual([]);
});

// pick-tests and checks are the gates, and every other job before the release is a slow test
test('it gives each slow test of main.yml a slow-tests entry', async () => {
  const ctx = await setupTest();

  const gates = new Set(['pick-tests', 'checks']);

  const slowJobs = ctx.testJobs.map((entry) => entry.id).filter((id) => !gates.has(id));

  expect(slowJobs.toSorted()).toStrictEqual(ctx.slowTests.toSorted());
});

// A release job runs on a push and never on a dispatch or a schedule, and stops after a failed or
// cancelled test job by the two contains() terms.
test('it runs each release job on a push only', async () => {
  const ctx = await setupTest();

  const conditions = ctx.releaseJobs.map((entry) => entry.condition);

  expect(conditions.length).toBeGreaterThan(0);

  expect(conditions).toSatisfyAll(
    (condition: string) =>
      condition.startsWith(`\${{!cancelled()&&github.event_name=='push'&&`) &&
      condition.split('github.event_name').length === 2 &&
      !condition.includes('||'),
  );
});

test('it stops each release job after a failed or cancelled test job', async () => {
  const ctx = await setupTest();

  expect(ctx.releaseJobs.map((entry) => entry.condition)).toSatisfyAll(
    (condition: string) =>
      condition.includes("!contains(needs.*.result,'failure')") &&
      condition.includes("!contains(needs.*.result,'cancelled')"),
  );
});

test('it makes each release job need every test job', async () => {
  const ctx = await setupTest();

  const testIDs = ctx.testJobs.map((entry) => entry.id);

  const lacking = ctx.releaseJobs
    .filter((entry) => !testIDs.every((id) => entry.needs.includes(id)))
    .map((entry) => entry.id);

  expect(lacking).toStrictEqual([]);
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

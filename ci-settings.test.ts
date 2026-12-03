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

// pick-tests and checks are the gates, and every other job before the release is a slow test
test('it gives each slow test of main.yml a slow-tests entry', async () => {
  const ctx = await setupTest();

  const gates = new Set(['pick-tests', 'checks']);

  const slowJobs = ctx.testJobs.map((entry) => entry.id).filter((id) => !gates.has(id));

  expect(slowJobs.toSorted()).toStrictEqual(ctx.slowTests.toSorted());
});

// A release job stops after a failed test job either by the two contains() terms, or by needing
// the release job to have succeeded, which only runs after every test job passed.
test('it runs each release job on a push only, after no failed or cancelled job', async () => {
  const ctx = await setupTest();

  const noFailure = [
    "!contains(needs.*.result,'failure')",
    "!contains(needs.*.result,'cancelled')",
  ];

  const unsafe = ctx.releaseJobs
    .filter(
      (entry) =>
        !entry.condition.includes("github.event_name=='push'") ||
        !entry.condition.includes('!cancelled()') ||
        !(
          noFailure.every((term) => entry.condition.includes(term)) ||
          entry.condition.includes("needs.release.result=='success'")
        ),
    )
    .map((entry) => entry.id);

  expect(ctx.releaseJobs.length).toBeGreaterThan(0);
  expect(unsafe).toStrictEqual([]);
});

test('it makes each release job need every test job', async () => {
  const ctx = await setupTest();

  const testIDs = ctx.testJobs.map((entry) => entry.id);

  const lacking = ctx.releaseJobs
    .filter((entry) => !testIDs.every((id) => entry.needs.includes(id)))
    .map((entry) => entry.id);

  expect(lacking).toStrictEqual([]);
});

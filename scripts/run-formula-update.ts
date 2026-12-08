import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { $ } from 'bun';
import { pickFormulaCommitMessage } from './pick-formula-commit-message';

interface FormulaUpdate {
  readonly root: string;

  readonly tapURL: string;

  // The version of the release the binaries went to, as the release-assets job output it.
  readonly version: string;

  // The SHA-256 of dist/SHA256SUMS, as the job that built the binaries output it.
  readonly checksumsDigest: string;

  readonly workDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export async function runFormulaUpdate(update: FormulaUpdate): Promise<void> {
  const sumsPath = join(update.root, 'dist', 'SHA256SUMS');

  if (update.version === '') {
    throw new Error('no version to write the formula for');
  }

  // The formula pins each binary's SHA-256 from this file, so it must be the file the build job
  // output and the release holds.
  if (
    update.checksumsDigest === '' ||
    new Bun.CryptoHasher('sha256').update(readFileSync(sumsPath)).digest('hex') !==
      update.checksumsDigest
  ) {
    throw new Error('dist/SHA256SUMS does not match the digest the build job output');
  }

  const tap = join(update.workDir, 'tap');
  const env = { ...update.env };

  await $`git clone --quiet ${update.tapURL} ${tap}`.env(env).quiet();

  const formulaPath = join(tap, 'Formula', 'atc.rb');

  const tapVersion = existsSync(formulaPath)
    ? /^\s*version "(?<version>[^"]+)"$/mu.exec(readFileSync(formulaPath, 'utf8'))?.groups?.[
        'version'
      ]
    : undefined;

  if (tapVersion !== undefined && Bun.semver.order(tapVersion, update.version) === 1) {
    process.stdout.write(`formula already at ${tapVersion}, newer than ${update.version}\n`);

    return;
  }

  mkdirSync(join(tap, 'Formula'), { recursive: true });

  const formula =
    await $`bash ${join(update.root, 'scripts', 'build-formula.sh')} ${update.version} ${sumsPath}`
      .env(env)
      .text();

  await Bun.write(formulaPath, formula);
  await $`git config user.name ${'github-actions[bot]'}`.cwd(tap).env(env);

  await $`git config user.email ${'41898282+github-actions[bot]@users.noreply.github.com'}`
    .cwd(tap)
    .env(env);

  await $`git add Formula/atc.rb`.cwd(tap).env(env);

  const diff = await $`git diff --cached --quiet`.cwd(tap).env(env).nothrow();

  const message = pickFormulaCommitMessage(diff.exitCode, update.version);

  if (message === null) {
    process.stdout.write(`formula already at ${update.version}\n`);
  } else {
    await $`git commit --quiet -m ${message}`.cwd(tap).env(env);
  }

  await $`git push --quiet`.cwd(tap).env(env);
}

if (import.meta.main) {
  try {
    await runFormulaUpdate({
      root: process.cwd(),
      tapURL: `https://x-access-token:${process.env['GH_TOKEN'] ?? ''}@github.com/${process.env['TAP'] ?? ''}.git`,
      version: process.env['VERSION'] ?? '',
      checksumsDigest: process.env['BINARIES_SHA256SUMS'] ?? '',
      workDir: process.cwd(),
      env: process.env,
    });
  } catch (error) {
    // the shell error names the command and its arguments, which hold the tap token
    process.stderr.write(
      `run-formula-update: ${error instanceof $.ShellError ? `a command exited ${error.exitCode}: ${error.stderr.toString().trim()}` : String(error)}\n`,
    );

    process.exit(1);
  }
}

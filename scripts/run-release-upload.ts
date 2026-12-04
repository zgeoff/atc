import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { $ } from 'bun';
import { z } from 'zod';

interface ReleaseUpload {
  readonly root: string;

  readonly repository: string;

  // The SHA-256 of dist/SHA256SUMS, as the job that built the binaries output it.
  readonly checksumsDigest: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

const MANIFEST_SCHEMA = z.object({ version: z.string().min(1) });
const TAG_PREFIX = '@zgeoff/atc@';

export async function runReleaseUpload(upload: ReleaseUpload): Promise<void> {
  const manifestJSON: unknown = await Bun.file(join(upload.root, 'package.json')).json();

  const manifest = MANIFEST_SCHEMA.parse(manifestJSON);
  const binaries = [...new Bun.Glob('dist/atc-*').scanSync({ cwd: upload.root })].toSorted();

  if (binaries.length === 0) {
    throw new Error(`no binaries match dist/atc-* under ${upload.root}`);
  }

  await verifyBinaries(upload.root, upload.checksumsDigest, binaries);

  const wanted = [...binaries, 'dist/SHA256SUMS'].map((path) => path.replace(/^dist\//u, ''));
  const tag = `${TAG_PREFIX}${manifest.version}`;

  await uploadMissing(upload, tag, wanted);
}

// The release ships the bytes the run built and tested, so the checksum file must be the one the
// build job output, and each binary must match its line there.
async function verifyBinaries(
  root: string,
  checksumsDigest: string,
  binaries: readonly string[],
): Promise<void> {
  const sumsPath = join(root, 'dist', 'SHA256SUMS');

  if (checksumsDigest === '' || hashFile(sumsPath) !== checksumsDigest) {
    throw new Error(`dist/SHA256SUMS does not match the digest the build job output`);
  }

  const sums = await Bun.file(sumsPath).text();

  const listed = new Map(
    sums
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [digest = '', name = ''] = line.split(/\s+/u);

        return [name.replace(/^\*/u, ''), digest] as const;
      }),
  );

  const missing = [...listed.keys()].filter((name) => !binaries.includes(`dist/${name}`));

  if (missing.length > 0) {
    throw new Error(`dist/SHA256SUMS lists ${missing.join(', ')}, which the download lacks`);
  }

  for (const binary of binaries) {
    const name = binary.replace(/^dist\//u, '');

    if (listed.get(name) !== hashFile(join(root, binary))) {
      throw new Error(`${binary} does not match its line in dist/SHA256SUMS`);
    }
  }
}

function hashFile(path: string): string {
  return new Bun.CryptoHasher('sha256').update(readFileSync(path)).digest('hex');
}

const ASSET_SCHEMA = z.object({ name: z.string() });
const RELEASE_SCHEMA = z.object({ assets: z.array(ASSET_SCHEMA) });

// Uploads only the assets the release lacks, and never replaces one, so a later run leaves what an
// earlier run attached.
async function uploadMissing(
  upload: ReleaseUpload,
  tag: string,
  wanted: readonly string[],
): Promise<void> {
  const view = await $`gh release view ${tag} --repo ${upload.repository} --json assets`
    .env({ ...upload.env })
    .nothrow()
    .quiet();

  if (view.exitCode !== 0) {
    if (!view.stderr.toString().includes('release not found')) {
      throw new Error(`gh release view ${tag} failed: ${view.stderr.toString().trim()}`);
    }

    process.stdout.write(`no release ${tag} yet; nothing to attach\n`);

    return;
  }

  const viewed: unknown = JSON.parse(view.stdout.toString());
  const assets = RELEASE_SCHEMA.parse(viewed);
  const missing = collectMissingAssets(wanted, assets.assets);

  if (missing.length === 0) {
    process.stdout.write(`release ${tag} already holds every binary\n`);

    return;
  }

  const paths = missing.map((name) => `dist/${name}`);

  await $`gh release upload ${tag} ${paths} --repo ${upload.repository}`
    .cwd(upload.root)
    .env({ ...upload.env });
}

function collectMissingAssets(
  wanted: readonly string[],
  assets: readonly { readonly name: string }[],
): string[] {
  return wanted.filter((name) => !assets.some((asset) => asset.name === name));
}

if (import.meta.main) {
  try {
    await runReleaseUpload({
      root: process.cwd(),
      repository: process.env['GITHUB_REPOSITORY'] ?? '',
      checksumsDigest: process.env['BINARIES_SHA256SUMS'] ?? '',
      env: process.env,
    });
  } catch (error) {
    process.stderr.write(
      `run-release-upload: ${error instanceof Error ? error.message : String(error)}\n`,
    );

    process.exit(1);
  }
}

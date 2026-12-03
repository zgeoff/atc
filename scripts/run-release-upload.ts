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

  await uploadMissing(upload, tag, binaries, wanted);
  await requireOlderReleasesShipped(upload, manifest.version, wanted);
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

async function uploadMissing(
  upload: ReleaseUpload,
  tag: string,
  binaries: readonly string[],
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

  if (collectMissingAssets(wanted, assets.assets).length === 0) {
    process.stdout.write(`release ${tag} already holds every binary\n`);

    return;
  }

  await $`gh release upload ${tag} ${binaries} dist/SHA256SUMS --clobber --repo ${upload.repository}`
    .cwd(upload.root)
    .env({ ...upload.env });
}

function collectMissingAssets(
  wanted: readonly string[],
  assets: readonly { readonly name: string }[],
): string[] {
  return wanted.filter((name) => !assets.some((asset) => asset.name === name));
}

const RELEASE_LIST_SCHEMA = z.array(z.object({ tagName: z.string() }));

// This run's binaries carry its own version, so they go to no other release. An older release that
// lacks binaries fails the run and names the tag, so it is never left unshipped without notice.
async function requireOlderReleasesShipped(
  upload: ReleaseUpload,
  version: string,
  wanted: readonly string[],
): Promise<void> {
  const list =
    await $`gh release list --repo ${upload.repository} --exclude-drafts --limit 100 --json tagName`
      .env({ ...upload.env })
      .quiet();

  const listed: unknown = JSON.parse(list.stdout.toString());
  const releases = RELEASE_LIST_SCHEMA.parse(listed);

  const tags = collectOlderTags(
    releases.map((release) => release.tagName),
    version,
  );

  const unshipped: string[] = [];

  for (const tag of tags) {
    const view = await $`gh release view ${tag} --repo ${upload.repository} --json assets`
      .env({ ...upload.env })
      .quiet();

    const viewed: unknown = JSON.parse(view.stdout.toString());

    if (collectMissingAssets(wanted, RELEASE_SCHEMA.parse(viewed).assets).length > 0) {
      unshipped.push(tag);
    }
  }

  if (unshipped.length > 0) {
    throw new Error(
      `${unshipped.join(', ')} lack binaries that no later run can attach: re-run the failed jobs of the main run that tagged each one`,
    );
  }
}

const OLDER_RELEASE_LIMIT = 5;

// The newest OLDER_RELEASE_LIMIT releases below the checkout's version, newest first.
function collectOlderTags(tags: readonly string[], version: string): string[] {
  return tags
    .filter((tag) => tag.startsWith(TAG_PREFIX))
    .map((tag) => tag.slice(TAG_PREFIX.length))
    .filter((other) => Bun.semver.order(other, version) === -1)
    .toSorted((left, right) => Bun.semver.order(right, left))
    .slice(0, OLDER_RELEASE_LIMIT)
    .map((other) => `${TAG_PREFIX}${other}`);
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

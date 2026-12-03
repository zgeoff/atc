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

export async function runReleaseUpload(upload: ReleaseUpload): Promise<void> {
  const manifestJSON: unknown = await Bun.file(join(upload.root, 'package.json')).json();

  const manifest = MANIFEST_SCHEMA.parse(manifestJSON);
  const binaries = [...new Bun.Glob('dist/atc-*').scanSync({ cwd: upload.root })].toSorted();

  if (binaries.length === 0) {
    throw new Error(`no binaries match dist/atc-* under ${upload.root}`);
  }

  await verifyBinaries(upload.root, upload.checksumsDigest, binaries);

  await $`gh release upload ${`@zgeoff/atc@${manifest.version}`} ${binaries} dist/SHA256SUMS --clobber --repo ${upload.repository}`
    .cwd(upload.root)
    .env({ ...upload.env });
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

import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  linkSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';

export type ConfigWrite =
  | { readonly kind: 'written'; readonly backup: string }

  // the backup was there already, so the write that made it reports the change
  | { readonly kind: 'rewritten' }

  // the file changed after it was read, such as by an edit the user saved
  | { readonly kind: 'superseded' }
  | { readonly kind: 'failed'; readonly cause: string };

export function writeMigratedConfig(
  file: string,
  oldText: string,
  config: Readonly<Record<string, unknown>>,
  userID: number | undefined = process.geteuid?.(),
): ConfigWrite {
  try {
    // a rename onto a symlink would replace the link and leave the file it names as it was
    const target = realpathSync(file);
    const stats = statSync(target);
    const mode = stats.mode & 0o777;

    // a rename needs only a writable folder, and root passes every access check
    if ((mode & 0o222) === 0) {
      return { kind: 'failed', cause: 'the file is read-only' };
    }

    // the new file would belong to this user, and could lock its owner out
    if (stats.uid !== userID) {
      return { kind: 'failed', cause: 'another user owns the file' };
    }

    accessSync(target, constants.W_OK);

    const backup = `${target}.bak-${createHash('sha256').update(oldText).digest('hex').slice(0, 12)}`;
    const newText = `${JSON.stringify(config, null, 2)}\n`;
    const isNewBackup = tryWriteBackup(backup, oldText, mode);

    if (!isNewBackup && readFileSync(backup, 'utf8') !== oldText) {
      return { kind: 'failed', cause: `${backup} holds something else` };
    }

    return withStagedFile(target, newText, mode, (staged) => {
      const currentText = readFileSync(target, 'utf8');

      if (currentText === oldText) {
        renameSync(staged, target);
      } else if (currentText !== newText) {
        return { kind: 'superseded' };
      }

      return isNewBackup ? { kind: 'written', backup } : { kind: 'rewritten' };
    });
  } catch (error) {
    return { kind: 'failed', cause: readErrorCode(error) ?? 'the write failed' };
  }
}

function tryWriteBackup(backup: string, text: string, mode: number): boolean {
  return withStagedFile(backup, text, mode, (staged) => {
    try {
      linkSync(staged, backup);

      return true;
    } catch (error) {
      if (readErrorCode(error) === 'EEXIST') {
        return false;
      }

      throw error;
    }
  });
}

function withStagedFile<Result>(
  path: string,
  text: string,
  mode: number,
  publish: (staged: string) => Result,
): Result {
  const staged = `${path}.${randomUUID()}.tmp`;

  try {
    writeFileSync(staged, text, { flag: 'wx', mode: 0o600 });
    chmodSync(staged, mode);

    return publish(staged);
  } finally {
    rmSync(staged, { force: true });
  }
}

function readErrorCode(error: unknown): string | null {
  const code: unknown = error instanceof Error ? Reflect.get(error, 'code') : undefined;

  return typeof code === 'string' ? code : null;
}

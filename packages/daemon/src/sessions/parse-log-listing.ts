import { isSafeLogName } from './is-safe-log-name';

export interface LogFileEntry {
  readonly name: string;
  readonly size: number;
}

const LISTED_FILE = /^\s*(?<size>\d+) \.\/(?<name>.+)$/u;

// Each line is the output of wc -c: a size and a name. A name that is not safe is dropped, which
// also drops the pieces of a name that holds a newline, and the total line holds no name.
export function parseLogListing(stdout: string): LogFileEntry[] {
  return stdout.split('\n').flatMap((line) => {
    const groups = LISTED_FILE.exec(line)?.groups;

    if (groups === undefined) {
      return [];
    }

    const name = groups['name'] ?? '';

    return isSafeLogName(name) ? [{ name, size: Number(groups['size']) }] : [];
  });
}

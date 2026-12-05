import type { ExecutionProvider } from '@atc/plugin-api';
import { buildTranscriptWindowArgs } from './build-transcript-window-args';
import { BLOCK_BYTES, NO_TRANSCRIPT_CODE, RESPONSE_FIELDS } from './constants';
import { parseLogListing } from './parse-log-listing';
import type { LogFileEntry } from './parse-log-listing';
import { parseTranscriptWindow } from './parse-transcript-window';
import type { LogWindow } from './types';

// The agent's home may be a link its owner set, but no folder below it may be. Each step enters a
// folder and checks that the working directory is that folder's own place below its parent, so a
// link, or a swap for one at any moment, lands elsewhere and is refused.
const ENTER_FOLDERS = `[ -e "$1" ] || exit ${NO_TRANSCRIPT_CODE}
cd -P -- "$1" || exit 4
here=$(pwd -P) || exit 4
refuse() {
  if [ -e "$1" ] && [ ! -L "$1" ]; then exit 1; fi
  exit ${NO_TRANSCRIPT_CODE}
}
enter() {
  cd -P -- "$1" 2>/dev/null || return 1
  now=$(pwd -P) || return 1
  case $here in /) expected=/$1 ;; *) expected=$here/$1 ;; esac
  [ "$now" = "$expected" ] || return 1
  here=$now
}
rel=$2
while [ -n "$rel" ]; do
  part=\${rel%%/*}
  case $rel in */*) rel=\${rel#*/} ;; *) rel= ;; esac
  enter "$part" || refuse "$part"
done`;

// Prints the size and the name of each regular file below the folder, one per line. find never
// follows a link, so a link is no regular file and never appears. A file with a second hard link
// may be a file from elsewhere, so it never appears either.
export const LIST_LOG_FILES_SCRIPT = `${ENTER_FOLDERS}
find . -mindepth 1 -maxdepth "$3" -type f -links 1 -name "$4" -exec wc -c {} + || exit 1`;

// Reads whole blocks of one file from the folder the steps above entered. The file opens once,
// right after its type check, and the checks that follow compare the open file with the name, so a
// link swapped in at the name is refused. The open file gives the size and has no other hard link.
export const READ_LOG_FILE_SCRIPT = `${ENTER_FOLDERS}
file=$3
while :; do
  case $file in
    */*)
      part=\${file%%/*}
      file=\${file#*/}
      enter "$part" || refuse "$part"
      ;;
    *) break ;;
  esac
done
[ -f "$file" ] && [ ! -L "$file" ] && exec 3< "$file" || exit ${NO_TRANSCRIPT_CODE}
[ -f "$file" ] && [ ! -L "$file" ] && [ "$file" -ef /dev/fd/3 ] || exit ${NO_TRANSCRIPT_CODE}
info=$(ls -lnL /dev/fd/3) || exit 1
read -r mode links _ _ size _ <<EOF
$info
EOF
case $mode in -*) ;; *) exit ${NO_TRANSCRIPT_CODE} ;; esac
[ "$links" = 1 ] || exit ${NO_TRANSCRIPT_CODE}
window=$(mktemp) || exit 1
trap 'rm -f "$window"' EXIT
dd bs=${BLOCK_BYTES} skip="$4" count="$5" of="$window" <&3 || exit 1
blocks=$(base64 < "$window") || exit 1
printf '${RESPONSE_FIELDS.map(() => '%s').join(String.raw`\n`)}\\n' ${RESPONSE_FIELDS.map((field) => field.value).join(' ')}`;

// A folder of logs: the agent's home, and the relative folder below it.
export interface LogFolder {
  readonly home: string;
  readonly folder: string;
}

export interface LogHost {
  // The regular files below the folder, down to depth levels, whose names match the glob; null
  // when the folder is missing.
  readonly listFiles: (
    where: LogFolder,
    depth: number,
    pattern: string,
  ) => Promise<readonly LogFileEntry[] | null>;

  // A window of one file; null when the file is gone, a link, or no regular file.
  readonly readWindow: (
    where: LogFolder,
    name: string,
    offset: number,
    length: number,
  ) => Promise<LogWindow | null>;
}

// An error that holds no path and no output of the host, because a caller sees its message.
class LogReadError extends Error {
  constructor(cause?: unknown) {
    super('the session log could not be read', { cause });

    this.name = 'LogReadError';
  }
}

export function createLogHost(
  provider: Pick<ExecutionProvider, 'runCommand'>,
  hostKey: string,
): LogHost {
  // A provider's own failure holds the text of the host, which no caller may see.
  const runCommand = async (request: Parameters<ExecutionProvider['runCommand']>[0]) => {
    try {
      return await provider.runCommand(request);
    } catch (error) {
      throw new LogReadError(error);
    }
  };

  return {
    listFiles: async (where, depth, pattern) => {
      const listed = await runCommand({
        argv: [
          'sh',
          '-c',
          LIST_LOG_FILES_SCRIPT,
          'sh',
          where.home,
          where.folder,
          String(depth),
          pattern,
        ],
        cwd: '/',
        host: hostKey,
      });

      if (listed.exitCode === NO_TRANSCRIPT_CODE) {
        return null;
      }

      if (listed.exitCode !== 0) {
        throw new LogReadError();
      }

      return parseLogListing(listed.stdout);
    },

    readWindow: async (where, name, offset, length) => {
      const [first, count] = buildTranscriptWindowArgs(name, offset, length).slice(1);

      const read = await runCommand({
        argv: [
          'sh',
          '-c',
          READ_LOG_FILE_SCRIPT,
          'sh',
          where.home,
          where.folder,
          name,
          first ?? '0',
          count ?? '1',
        ],
        cwd: '/',
        host: hostKey,
      });

      if (read.exitCode === NO_TRANSCRIPT_CODE) {
        return null;
      }

      const window =
        read.exitCode === 0 ? parseTranscriptWindow(read.stdout, offset, length) : null;

      if (window === null) {
        throw new LogReadError();
      }

      return window;
    },
  };
}

import type { FullTranscriptRow } from '@atcx/contract';
import type { SessionLogFile } from './read-session-log-files';
import type { TranscriptWindow } from './types';

// A row is capped far below this, so a result read past it would only be cut again.
const STORED_OUTPUT_READ_BYTES = 524_288;

interface StoredOutputOptions {
  readonly findStoredOutput: (resultText: string) => string | null;
  readonly files: readonly SessionLogFile[];
  readonly readWindow: (
    name: string,
    offset: number,
    length: number,
  ) => Promise<TranscriptWindow | null>;
}

// Replaces the preview in each tool result of a row with the file that holds the whole result, when
// the session's listing has that file. A result with no such file keeps its preview.
export function makeStoredOutputExpander(
  options: StoredOutputOptions,
): (row: FullTranscriptRow) => Promise<FullTranscriptRow> {
  const decoder = new TextDecoder();

  const readStored = async (text: string): Promise<string | null> => {
    const relativeName = options.findStoredOutput(text);

    const file =
      relativeName === null
        ? undefined
        : options.files.find(
            (entry) => entry.thread === null && entry.name.endsWith(`/${relativeName}`),
          );

    if (file === undefined) {
      return null;
    }

    const length = Math.min(file.size, STORED_OUTPUT_READ_BYTES);

    const window = await options.readWindow(file.name, 0, length);

    return window === null ? null : decoder.decode(window.bytes.subarray(0, length));
  };

  return async (row) => {
    const blocks = await Promise.all(
      row.blocks.map(async (block) => {
        if (block.type !== 'tool_result') {
          return block;
        }

        const stored = await readStored(block.text);

        return stored === null ? block : { ...block, text: stored };
      }),
    );

    return { ...row, blocks };
  };
}

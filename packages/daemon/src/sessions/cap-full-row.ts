import { truncateToBytes } from '@atc/core';
import type { FullTranscriptRow } from '@atcx/contract';

// Cuts the longest fields of a row until its JSON fits the budget, and marks the row cut. A row
// that already fits comes back as it is, and a row that no cut fits comes back as one omitted
// part.
export function capFullRow(row: FullTranscriptRow, maxBytes: number): FullTranscriptRow {
  return Buffer.byteLength(JSON.stringify(row)) <= maxBytes
    ? row
    : capToFit(row, maxBytes, maxBytes);
}

const MIN_FIELD_BYTES = 1024;

function capToFit(row: FullTranscriptRow, maxBytes: number, fieldBytes: number): FullTranscriptRow {
  const nextBytes = Math.max(Math.floor(fieldBytes / 2), MIN_FIELD_BYTES);

  const capped: FullTranscriptRow = {
    ...row,
    truncated: true,
    blocks: row.blocks.map((block) => capBlock(block, nextBytes)),
  };

  if (Buffer.byteLength(JSON.stringify(capped)) <= maxBytes) {
    return capped;
  }

  return nextBytes === MIN_FIELD_BYTES
    ? {
        ...row,
        truncated: true,
        blocks: [{ type: 'omitted', bytes: Buffer.byteLength(JSON.stringify(row)) }],
      }
    : capToFit(row, maxBytes, nextBytes);
}

function capBlock(
  block: FullTranscriptRow['blocks'][number],
  maxBytes: number,
): FullTranscriptRow['blocks'][number] {
  if (block.type === 'text' || block.type === 'thinking' || block.type === 'tool_result') {
    return { ...block, text: truncateToBytes(block.text, maxBytes) };
  }

  if (block.type === 'tool_use') {
    return { ...block, input: truncateToBytes(block.input, maxBytes) };
  }

  return block;
}

import { serialize } from 'bun:jsc';

// Under the session bridge's 1 MiB line limit, with room for the id and the flag.
export const MAX_FRAME_SLICE = 512 * 1024;

// A frame is one structured clone value, which keeps undefined, bigint and byte arrays that JSON
// loses, cut into lines of base64: `<id> more <slice>` for each part but the last, which says end.
export function encodeFrameParts(id: number, value: unknown): string[] {
  const encoded = Buffer.from(serialize(value)).toString('base64');
  const parts: string[] = [];

  for (let start = 0; start === 0 || start < encoded.length; start += MAX_FRAME_SLICE) {
    const slice = encoded.slice(start, start + MAX_FRAME_SLICE);
    const flag = start + MAX_FRAME_SLICE >= encoded.length ? 'end' : 'more';

    parts.push(`${id} ${flag} ${slice}`);
  }

  return parts;
}

import { deserialize } from 'bun:jsc';

export type FramePartReading =
  | { readonly kind: 'partial' }
  | { readonly kind: 'frame'; readonly value: unknown }
  | { readonly kind: 'malformed' };

const FRAME_PART = /^(?<id>\d+) (?<flag>more|end) (?<slice>[A-Za-z0-9+/=]*)$/u;

// Joins the parts of each frame by its id, so the parts of two frames may arrive interleaved.
export function createFrameDecoder() {
  const pending = new Map<string, string[]>();

  return {
    readPart: (line: string): FramePartReading => {
      const groups = FRAME_PART.exec(line)?.groups;

      if (groups === undefined) {
        return { kind: 'malformed' };
      }

      const id = groups['id'] ?? '';
      const flag = groups['flag'];
      const slice = groups['slice'] ?? '';
      const slices = pending.get(id) ?? [];

      slices.push(slice);

      if (flag === 'more') {
        pending.set(id, slices);

        return { kind: 'partial' };
      }

      pending.delete(id);

      try {
        return { kind: 'frame', value: deserialize(Buffer.from(slices.join(''), 'base64')) };
      } catch {
        return { kind: 'malformed' };
      }
    },
  };
}

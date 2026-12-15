const DEFAULT_OUTPUT_CAP_BYTES = 1024 * 1024;

// The failure detail when the serialized output is larger than the cap, else null. An unset cap
// means the default of 1 MiB.
export function describeOutputOverCap(output: unknown, capBytes?: number): string | null {
  const cap = capBytes ?? DEFAULT_OUTPUT_CAP_BYTES;

  if (Buffer.byteLength(JSON.stringify(output)) <= cap) {
    return null;
  }

  const size = cap === DEFAULT_OUTPUT_CAP_BYTES ? '1 MiB' : `${String(cap)} bytes`;

  return `the structured output is larger than ${size}`;
}

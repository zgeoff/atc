// The encodings that Bun's `fetch` decodes. It passes a body in any other encoding on as sent.
const FORMATS: ReadonlyMap<string, Bun.CompressionFormat> = new Map<string, Bun.CompressionFormat>([
  ['gzip', 'gzip'],
  ['x-gzip', 'gzip'],
  ['deflate', 'deflate'],
  ['br', 'brotli'],
  ['zstd', 'zstd'],
]);

// Bun's `fetch` accepts a compressed body that was cut short but framed correctly. This takes a
// response fetched with `decompress: false` and decodes it, so such a body rejects.
export async function readBodyStart(response: Response): Promise<string> {
  if (response.body === null) {
    return '';
  }

  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase() ?? '';
  const format = FORMATS.get(encoding);

  const start =
    format === undefined
      ? await readTextStart(response.body)
      : await readDecodedStart(response.body, format);

  return start;
}

// A verification answer holds a short challenge, so a longer body is cut.
const BODY_LIMIT = 4096;

async function readTextStart(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;

  while (size < BODY_LIMIT) {
    const read = await reader.read();

    if (read.done) {
      break;
    }

    chunks.push(read.value);

    size += read.value.length;
  }

  await reader.cancel();

  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, BODY_LIMIT));
}

async function readDecodedStart(
  body: ReadableStream<Uint8Array<ArrayBuffer>>,
  format: Bun.CompressionFormat,
): Promise<string> {
  const sent = body.getReader();

  const first = await sent.read();

  // An empty body can name an encoding, and holds nothing to decode.
  if (first.done) {
    return '';
  }

  const whole = new ReadableStream<Uint8Array<ArrayBuffer>>({
    start: (controller) => {
      controller.enqueue(first.value);
    },
    pull: async (controller) => {
      const next = await sent.read();

      if (next.done) {
        controller.close();
      } else {
        controller.enqueue(next.value);
      }
    },
    cancel: (reason) => sent.cancel(reason),
  });

  return readTextStart(whole.pipeThrough(new DecompressionStream(format)));
}

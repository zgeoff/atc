import { ignoreRejection } from '@zgeoff/std';

export function startOutputCapture(stream: ReadableStream<Uint8Array>) {
  let text = '';

  const decoder = new TextDecoder();

  ignoreRejection(
    (async () => {
      for await (const chunk of stream) {
        text += decoder.decode(chunk, { stream: true });
      }
    })(),
    'a read that fails leaves the text short, which the test that waits for it reports',
  );

  return { read: () => text };
}

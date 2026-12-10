export interface LineFeed {
  // Each line written, without its newline. The first listener also hears every line written
  // before it was added.
  readonly onLine: (listener: (line: string) => void) => void;

  readonly write: (chunk: Uint8Array) => void;

  // Sends the last line when it has no newline after it.
  readonly end: () => void;
}

export function createLineFeed(): LineFeed {
  const decoder = new TextDecoder();

  const listeners: ((line: string) => void)[] = [];
  const held: string[] = [];
  let partial = '';

  const sendLine = (line: string): void => {
    if (listeners.length === 0) {
      held.push(line);

      return;
    }

    for (const listener of listeners) {
      listener(line);
    }
  };

  return {
    onLine: (listener) => {
      listeners.push(listener);

      for (const line of held.splice(0)) {
        listener(line);
      }
    },

    write: (chunk) => {
      const lines = `${partial}${decoder.decode(chunk, { stream: true })}`.split('\n');

      partial = lines.pop() ?? '';

      for (const line of lines) {
        sendLine(line);
      }
    },

    end: () => {
      const last = `${partial}${decoder.decode()}`;

      partial = '';

      if (last !== '') {
        sendLine(last);
      }
    },
  };
}

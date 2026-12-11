import { openBridgeLineSocket } from './open-bridge-line-socket';

export interface BridgeSocket {
  readonly writeLine: (value: Readonly<Record<string, unknown>>) => void;
  readonly end: () => void;

  readonly closed: Promise<void>;
}

// A session bridge connection that carries one JSON object per line, and skips any other line.
export async function openBridgeSocket(
  path: string,
  onLine: (line: Readonly<Record<string, unknown>>) => void,
): Promise<BridgeSocket> {
  const socket = await openBridgeLineSocket(path, (line) => {
    const parsed = parseLine(line);

    if (parsed !== null) {
      onLine(parsed);
    }
  });

  return {
    writeLine: (value) => {
      socket.writeLine(JSON.stringify(value));
    },
    end: socket.end,
    closed: socket.closed,
  };
}

function parseLine(line: string): Readonly<Record<string, unknown>> | null {
  try {
    const parsed: unknown = JSON.parse(line);

    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? Object.fromEntries(Object.entries(parsed))
      : null;
  } catch {
    return null;
  }
}

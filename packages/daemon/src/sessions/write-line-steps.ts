import type { LineInputStep } from '@atc/plugin-api';

interface LineTerminal {
  readonly write: (data: string) => void;
  readonly isLive: () => boolean;
  readonly isPermissionPending: () => boolean;
}

export async function writeLineSteps(
  steps: readonly LineInputStep[],
  terminal: LineTerminal,
  wait: (delayMs: number) => Promise<void>,
): Promise<'ok' | 'dead' | 'permission_pending'> {
  for (const step of steps) {
    if (typeof step !== 'string') {
      await wait(step.pauseMs);

      continue;
    }

    if (!terminal.isLive()) {
      return 'dead';
    }

    // The agent can open a permission prompt while the line waits its turn or a pause, and the
    // line's Enter would confirm the option the prompt highlights.
    if (terminal.isPermissionPending()) {
      return 'permission_pending';
    }

    terminal.write(step);
  }

  return 'ok';
}

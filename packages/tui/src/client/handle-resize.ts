import { ansi } from '@atc/core';
import { ignoreRejection } from '@zgeoff/std';
import type { SessionKey } from '../fleet/session-key';
import { cols } from '../terminal/cols';

export interface HandleResizeDeps {
  // the session the TUI holds an attachment to, which a resize reaches in any screen
  readonly attachedKey: SessionKey | null;

  readonly restartPrompt: string | null;
  readonly ptyRows: number;
  readonly write: (chunk: string) => void;
  readonly sendQuiet: (
    daemon: SessionKey['daemon'],
    method: string,
    params?: Readonly<Record<string, unknown>>,
  ) => Promise<void>;
  readonly drawMode: () => void;
}

export function handleResize(deps: HandleResizeDeps): void {
  if (deps.restartPrompt !== null) {
    deps.write(ansi.clear + deps.restartPrompt);

    return;
  }

  if (deps.attachedKey !== null) {
    ignoreRejection(
      deps.sendQuiet(deps.attachedKey.daemon, 'session.resize', {
        session: deps.attachedKey.id,
        cols: cols(),
        rows: deps.ptyRows,
      }),
      'sendQuiet drops a failure on purpose: a lost connection attaches again at the new size',
    );
  }

  deps.drawMode();
}

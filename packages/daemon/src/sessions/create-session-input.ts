import type { MenuKeys, ScreenMenu } from '@atc/plugin-api';
import { STANDARD_MENU_KEYS, planTypedLineInput } from '@atc/plugin-api';
import type { SessionState } from '@atc/protocol';
import type { MenuView, SessionID } from '@atcx/contract';
import { toSettledResult } from '@zgeoff/std';
import type { Clock } from '@zgeoff/std';
import { applyMenuChoice } from './apply-menu-choice';
import type { MenuChoice, MenuChoiceResult } from './apply-menu-choice';
import { buildMenuView } from './build-menu-view';
import type { ScreenText } from './create-screen-model';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';
import type { SessionTurns } from './create-session-turns';
import type { MenuTerminal, MenuTiming } from './menu-terminal';
import { readKnownMenu } from './read-known-menu';
import { readWholeMenu } from './read-whole-menu';
import { requireSessionPluginDirs } from './require-session-plugin-dirs';
import type { Session } from './session';
import { writeLineSteps } from './write-line-steps';

interface SessionInputDeps {
  readonly manager: Pick<
    SessionManager,
    | 'sessions'
    | 'findSessionAdapter'
    | 'findProvider'
    | 'requireExecution'
    | 'findExecutionRefusal'
    | 'reopenHeadless'
    | 'log'
  >;
  readonly clock: Pick<Clock, 'now' | 'schedule'>;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;

  readonly menuTiming: MenuTiming;

  readonly turns: Pick<SessionTurns, 'addTurn' | 'queueTurn' | 'endQueuedTurn'>;
}

// A typed line's turn: its number, or null for a session whose agent reports no turns.
type SessionLineResult =
  | { readonly turn: number | null }
  | 'missing'
  | 'dead'
  | 'permission_pending';

export interface SessionInput {
  readonly writeSessionInput: (sessionID: SessionID, data: string) => 'ok' | 'missing' | 'dead';

  // Queues the line's turn under the effect ref of the keyed submit that sent it, if any.
  // A line can wait for an eject's store write, during which the caller's access can change.
  readonly writeSessionLine: (
    sessionID: SessionID,
    text: string,
    effectRef: string | null,
    canProceed: () => boolean,
  ) => Promise<SessionLineResult>;

  readonly readSessionScreen: (id: SessionID) => Promise<ScreenText | 'missing' | 'no_screen'>;

  readonly readSessionMenu: (
    id: SessionID,
  ) => Promise<MenuView | null | 'missing' | 'no_screen' | 'unsupported'>;

  readonly applySessionMenuChoice: (
    id: SessionID,
    choice: MenuChoice,
  ) => Promise<MenuChoiceResult | 'missing' | 'dead' | 'unsupported'>;
}

interface MenuAdapter {
  readonly findMenu: (text: string, rows?: number) => ScreenMenu | null;
  readonly promptsReportBlocked: boolean;
}

export function createSessionInput(deps: SessionInputDeps): SessionInput {
  const manager = deps.manager;
  const clock = deps.clock;
  const findRuntime = deps.findRuntime;
  const menuTiming = deps.menuTiming;
  const turns = deps.turns;

  // A headless session runs each line as a turn of its own, queued behind the running one. A
  // stopped one takes the line too, as the next turn of the work the stop kept.
  const requireHeadlessTurn = (session: Session): 'ok' | 'dead' => {
    manager.requireExecution(session, 'headless');

    if (session.state === 'exited' && session.keptHeadless !== true) {
      return 'dead';
    }

    requireSessionPluginDirs(manager, session, manager.findSessionAdapter(session));

    manager.reopenHeadless(session.id);

    return 'ok';
  };

  const getRuntime = (sessionID: SessionID): SessionRuntime => {
    const runtime = findRuntime(sessionID);

    if (runtime === undefined) {
      throw new Error(`session '${sessionID}' has no runtime`);
    }

    return runtime;
  };

  const buildMenuTerminal = (id: SessionID, adapter: MenuAdapter, keys: MenuKeys): MenuTerminal => {
    const runtime = getRuntime(id);
    const pty = manager.sessions.find((x) => x.id === id)?.pty ?? null;
    const findMenu = adapter.findMenu;

    const readState = (): SessionState =>
      manager.sessions.find((x) => x.id === id)?.state ?? 'exited';

    return {
      readScreenMenu: async () => {
        if (runtime.screen === null || !isMenuLive(adapter, readState())) {
          return null;
        }

        const shown = await runtime.screen.captureText({ keepTrailingSpaces: true });

        // The session can leave blocked while the capture waits, with the old prompt still drawn.
        if (!isMenuLive(adapter, readState())) {
          return null;
        }

        return findMenu(shown.text, shown.rows);
      },
      readLastOutputAt: () => runtime.lastOutputAt,
      write: (data) => {
        pty?.write(data);
      },
      keys,
      isLive: () => pty !== null && manager.sessions.find((x) => x.id === id)?.pty === pty,
      findWholeMenu: () => runtime.wholeMenu,
      recordWholeMenu: (menu) => {
        runtime.wholeMenu = menu;
      },
    };
  };

  const writeSessionInput = (sessionID: SessionID, data: string): 'ok' | 'missing' | 'dead' => {
    const session = manager.sessions.find((x) => x.id === sessionID);

    if (session === undefined) {
      return 'missing';
    }

    if (session.mode === 'headless') {
      if (requireHeadlessTurn(session) === 'dead') {
        return 'dead';
      }

      turns.queueTurn(sessionID, data.trimEnd());

      return 'ok';
    }

    if (session.pty === null) {
      return 'dead';
    }

    manager.requireExecution(session, 'input');

    const pty = session.pty;
    const runtime = getRuntime(sessionID);

    // Keys sent outside a menu read can open a different list that looks like the cached full menu,
    // which makes the cached copy stale.
    runtime.wholeMenu = null;

    runtime.input.schedule(() => {
      pty.write(data);
    });

    return 'ok';
  };

  return {
    writeSessionInput,

    writeSessionLine: async (sessionID, text, effectRef, canProceed) => {
      // A second eject can start its store write while the line waits on the first.
      for (
        let ejecting = findRuntime(sessionID)?.ejecting;
        ejecting !== undefined && ejecting !== null;
        ejecting = findRuntime(sessionID)?.ejecting
      ) {
        await ejecting;
      }

      const session = manager.sessions.find((x) => x.id === sessionID);

      if (session === undefined || !canProceed()) {
        return 'missing';
      }

      if (session.mode === 'headless') {
        if (requireHeadlessTurn(session) === 'dead') {
          return 'dead';
        }

        return { turn: await turns.addTurn(sessionID, text.trimEnd(), effectRef) };
      }

      // The terminal can exit while the turn is stored, so the line goes only to this one.
      const pty = session.pty;

      if (pty === null) {
        return 'dead';
      }

      manager.requireExecution(session, 'input');

      // Typed text would confirm the option the permission prompt has highlighted. Attaching or a
      // screen check can change state while the prompt is still open, so only the flag is reliable.
      // An agent whose adapter reads no menu has no tool that answers the prompt, so it takes the line.
      const isPermissionPending = () =>
        session.state === 'blocked' &&
        session.kind === 'permission' &&
        manager.findSessionAdapter(session)?.findMenu !== undefined;

      if (isPermissionPending()) {
        return 'permission_pending';
      }

      // The turn is stored before the line is typed, so the agent's report of the prompt finds it
      // queued.
      const turn =
        manager.findSessionAdapter(session)?.reportsTurns === true
          ? await turns.addTurn(sessionID, text, effectRef)
          : null;

      const runtime = getRuntime(sessionID);
      const bracketedPaste = runtime.screen?.hasBracketedPaste() ?? false;

      // A typed line can open a different list that looks like the cached full menu. The cached
      // copy would then be stale, so it is discarded.
      runtime.wholeMenu = null;

      const adapter = manager.findSessionAdapter(session);
      const steps = adapter?.planLineInput?.(text, { bracketedPaste }) ?? planTypedLineInput(text);

      const terminal = {
        write: (data: string) => {
          pty.write(data);
        },
        isLive: () => manager.sessions.find((x) => x.id === sessionID)?.pty === pty,
        isPermissionPending,
      };

      const typed = Promise.withResolvers<'ok' | 'dead' | 'permission_pending'>();

      runtime.input.schedule(() => {
        const result = writeLineSteps(steps, terminal, (delayMs) => Bun.sleep(delayMs));

        typed.resolve(result);

        return result;
      });

      const result = await typed.promise;

      if (result === 'ok') {
        return { turn };
      }

      if (turn !== null) {
        turns.endQueuedTurn(sessionID, turn, {
          kind: 'failed',
          reason: 'process_lost',
          detail: 'the line never reached the terminal',
          usage: null,
        });
      }

      return result;
    },

    readSessionScreen: (id) => {
      if (!manager.sessions.some((x) => x.id === id)) {
        return Promise.resolve('missing');
      }

      const screen = findRuntime(id)?.screen ?? null;

      return screen === null ? Promise.resolve('no_screen') : screen.captureText();
    },

    readSessionMenu: async (id) => {
      const session = manager.sessions.find((x) => x.id === id);

      if (session === undefined) {
        return 'missing';
      }

      const adapter = manager.findSessionAdapter(session);
      const findMenu = adapter?.findMenu;

      if (adapter === null || findMenu === undefined) {
        return 'unsupported';
      }

      const runtime = findRuntime(id);
      const screen = runtime?.screen ?? null;

      if (runtime === undefined || screen === null) {
        return 'no_screen';
      }

      const terminal = buildMenuTerminal(
        id,
        {
          findMenu,
          promptsReportBlocked: adapter.promptsReportBlocked === true,
        },
        adapter.menuKeys ?? STANDARD_MENU_KEYS,
      );

      const known = await readKnownMenu(terminal);

      if (known?.scroll === undefined || manager.findExecutionRefusal(session, 'input') !== null) {
        return known === null ? null : buildMenuView(known);
      }

      const read = Promise.withResolvers<ScreenMenu | null>();

      runtime.input.schedule(async () => {
        const result = await toSettledResult(
          readWholeMenu(terminal, { clock, timing: menuTiming }),
        );

        if (result.status === 'fulfilled') {
          read.resolve(result.value);
        } else {
          read.reject(result.reason);
        }
      });

      const whole = await read.promise;

      return whole === null ? null : buildMenuView(whole);
    },

    applySessionMenuChoice: (id, choice) => {
      const session = manager.sessions.find((x) => x.id === id);

      if (session === undefined) {
        return Promise.resolve('missing');
      }

      const adapter = manager.findSessionAdapter(session);
      const findMenu = adapter?.findMenu;

      if (adapter === null || findMenu === undefined) {
        return Promise.resolve('unsupported');
      }

      const runtime = getRuntime(id);
      const screen = runtime.screen;

      if (session.mode === 'headless' || session.pty === null || screen === null) {
        return Promise.resolve('dead');
      }

      manager.requireExecution(session, 'input');

      const terminal = buildMenuTerminal(
        id,
        {
          findMenu,
          promptsReportBlocked: adapter.promptsReportBlocked === true,
        },
        adapter.menuKeys ?? STANDARD_MENU_KEYS,
      );

      const applied = Promise.withResolvers<MenuChoiceResult>();

      runtime.input.schedule(async () => {
        const result = await toSettledResult(applyMenuChoice(terminal, choice, clock, menuTiming));

        if (result.status === 'fulfilled') {
          applied.resolve(result.value);
        } else {
          applied.reject(result.reason);
        }
      });

      return applied.promise;
    },
  };
}

function isMenuLive(adapter: MenuAdapter, state: SessionState): boolean {
  return !adapter.promptsReportBlocked || state === 'blocked';
}

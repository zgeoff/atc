import type { DaemonBoot } from '@atc/protocol';
import { ignoreRejection } from '@zgeoff/std';
import { match } from 'ts-pattern';
import type { ClientActor } from '../client/build-client-machine';
import type { SessionActions } from '../client/create-session-actions';
import type { DaemonLinks } from '../daemon-link/create-daemon-links';
import type { FleetMirror } from '../fleet/create-fleet-mirror';
import { toSessionKey } from '../fleet/session-key';
import type { SessionKey } from '../fleet/session-key';
import type { Grouping } from '../session-list/types';
import { KEY, isDown, isUp } from '../terminal/key';
import { applyJumpKey } from './apply-jump-key';
import { applyPromptKey } from './apply-prompt-key';
import type { OverlayConfirm, OverlayScreen } from './create-overlay-screen';
import { pickPinTarget } from './pick-pin-target';
import { pickTabTarget } from './pick-tab-target';

export interface OverlayKeyDeps {
  readonly service: ClientActor;
  readonly mirror: FleetMirror;
  readonly overlay: Pick<
    OverlayScreen,
    | 'notice'
    | 'render'
    | 'pickSessions'
    | 'listVisible'
    | 'keymap'
    | 'selected'
    | 'select'
    | 'syncSelection'
    | 'filter'
    | 'grouping'
    | 'jump'
    | 'readShownSessions'
  >;
  readonly actions: SessionActions;
  readonly links: Pick<DaemonLinks, 'stateOf'>;
  readonly getConfirm: () => OverlayConfirm;
  readonly getBoot: () => Pick<DaemonBoot, 'stale'>;
  readonly isLeaderKey: (buf: Buffer) => boolean;
  readonly showBase: () => void;
  readonly attach: (key: SessionKey) => Promise<void>;
  readonly restartDaemonOnce: () => Promise<void>;
  readonly logClientEvent: (line: string) => void;
  readonly quit: () => void;
}

export function applyOverlayKey(buf: Buffer, deps: OverlayKeyDeps) {
  if (deps.overlay.notice !== null) {
    deps.overlay.notice = null;

    deps.overlay.render();
  }

  const confirm = dropVanishedPrompt(deps);

  if (deps.isLeaderKey(buf)) {
    if (confirm !== 'none') {
      deps.service.send({ type: 'CONFIRM_DONE' });
    }

    deps.showBase();

    return;
  }

  if (confirm !== 'none') {
    applyPromptKey(buf, confirm, deps);

    return;
  }

  if (deps.overlay.jump !== null) {
    applyJumpKey(buf, deps);

    return;
  }

  if (applyOverlayFilterKey(buf, deps)) {
    return;
  }

  applyListKey(buf, deps);
}

// The list stops showing a prompt once its session leaves the fleet, so the prompt must not take
// the next key either.
function dropVanishedPrompt(deps: OverlayKeyDeps): OverlayConfirm {
  const confirm = deps.getConfirm();
  const confirmKey = deps.service.getSnapshot().context.confirmKey;

  if (confirm === 'none' || (confirmKey !== null && deps.mirror.has(confirmKey))) {
    return confirm;
  }

  deps.service.send({ type: 'CONFIRM_DONE' });

  return 'none';
}

function applyOverlayFilterKey(buf: Buffer, deps: OverlayKeyDeps): boolean {
  const overlay = deps.overlay;

  if (overlay.filter === null) {
    return false;
  }

  if (buf[0] === KEY.esc && buf.length === 1) {
    overlay.filter = null;

    overlay.render();

    return true;
  }

  if (buf[0] === KEY.backspace) {
    overlay.filter = overlay.filter.slice(0, -1);

    overlay.select(0);
    overlay.render();

    return true;
  }

  if (buf[0] === KEY.ctrlU) {
    overlay.filter = '';

    overlay.select(0);
    overlay.render();

    return true;
  }

  if (buf[0] === KEY.enter || isUp(buf) || isDown(buf)) {
    return false;
  }

  const text = buf.toString();
  let printable = text.length > 0;

  for (const character of text) {
    if (character < ' ' || character === '\u007F') {
      printable = false;
      break;
    }
  }

  if (printable) {
    overlay.filter += text;

    overlay.select(0);
    overlay.render();
  }

  return true;
}

const NEXT_GROUPING: Readonly<Record<Grouping, Grouping>> = {
  flat: 'repo',
  repo: 'place',
  place: 'flat',
};

function applyListKey(buf: Buffer, deps: OverlayKeyDeps) {
  const overlay = deps.overlay;
  const filtered = overlay.syncSelection();
  const sel = filtered[overlay.selected];
  const ch = buf.toString();

  if (ch === '/') {
    overlay.filter = '';

    overlay.select(0);
    overlay.render();

    return;
  }

  if (buf[0] === KEY.esc && buf.length === 1) {
    deps.showBase();

    return;
  }

  if (isDown(buf) || ch === 'j') {
    overlay.select(Math.min(filtered.length - 1, overlay.selected + 1));
    overlay.render();

    return;
  }

  if (isUp(buf) || ch === 'k') {
    overlay.select(Math.max(0, overlay.selected - 1));
    overlay.render();

    return;
  }

  if (deps.overlay.keymap === 'vim' && applyVimListKey(buf, deps, filtered.length)) {
    return;
  }

  if (buf[0] === KEY.tab) {
    const target = pickTabTarget(overlay.listVisible(), (key) => deps.mirror.doneAt.get(key));

    if (target !== undefined) {
      ignoreRejection(
        deps.attach(toSessionKey(target)),
        'attach shows a failure as a notice and goes back to the list',
      );
    }

    return;
  }

  if (buf[0] === KEY.enter && sel !== undefined && sel.alive) {
    ignoreRejection(
      deps.attach(toSessionKey(sel)),
      'attach shows a failure as a notice and goes back to the list',
    );

    return;
  }

  if (ch === 'f' && filtered.length > 0) {
    overlay.jump = { typed: '', prefix: '' };

    overlay.render();

    return;
  }

  if (ch === 'g') {
    overlay.grouping = NEXT_GROUPING[overlay.grouping];

    overlay.render();

    return;
  }

  if (ch === 'i') {
    deps.service.send({ type: 'HOME' });

    return;
  }

  if (ch === 'p' && sel !== undefined) {
    const target = pickPinTarget(sel, deps.mirror.sessions);

    target.pinned = !target.pinned;

    ignoreRejection(
      deps.actions.sendPinned(toSessionKey(target), target.pinned),
      'the action shows its failure in the list or as a notice',
    );

    overlay.render();

    return;
  }

  if ((ch === 'K' || ch === 'X') && sel !== undefined) {
    const key = toSessionKey(sel);

    const question =
      ch === 'K' && sel.alive
        ? ({ type: 'CONFIRM_KILL', key } as const)
        : ({ type: 'CONFIRM_END', key, namesMachine: sel.canDestroyHost === true } as const);

    deps.service.send(question);
    overlay.render();

    return;
  }

  applyActionKey(buf, deps);
}

// The list keys that only the vim keymap adds: `G` for the last row, and Ctrl-D and Ctrl-U for
// half the session rows the panel shows. `gg` stays out, because `g` already cycles the grouping.
function applyVimListKey(buf: Buffer, deps: OverlayKeyDeps, count: number): boolean {
  const overlay = deps.overlay;
  const ch = buf.toString();
  const half = Math.max(1, Math.floor(overlay.readShownSessions().filter(Boolean).length / 2));

  const target = match({ ch, first: buf[0], length: buf.length })
    .with({ ch: 'G' }, () => count - 1)
    .with({ first: KEY.ctrlD, length: 1 }, () => overlay.selected + half)
    .with({ first: KEY.ctrlU, length: 1 }, () => overlay.selected - half)
    .otherwise(() => null);

  if (target === null) {
    return false;
  }

  overlay.select(Math.max(0, Math.min(count - 1, target)));
  overlay.render();

  return true;
}

// the keys that act on the session or the daemon without changing the list
function applyActionKey(buf: Buffer, deps: OverlayKeyDeps) {
  const sel = deps.overlay.syncSelection()[deps.overlay.selected];
  const ch = buf.toString();

  if (ch === 'n') {
    deps.service.send({ type: 'SPAWN', resume: false });

    return;
  }

  if (ch === '?') {
    deps.service.send({ type: 'HELP' });

    return;
  }

  if (ch === 'u' && deps.getBoot().stale) {
    ignoreRejection(
      deps.restartDaemonOnce(),
      'a failed restart is logged, and the wait after it rejects only as the client exits',
    );

    return;
  }

  if (ch === 'H' && sel !== undefined && sel.mode === 'pty' && sel.alive && sel.canEject) {
    deps.service.send({ type: 'EJECT', key: toSessionKey(sel) });

    return;
  }

  if (ch === 'H') {
    deps.logClientEvent('ignored H on a session that cannot eject');

    return;
  }

  if (ch === 'P' && sel !== undefined && sel.resumable && (sel.mode === 'headless' || !sel.alive)) {
    ignoreRejection(
      deps.actions.adoptSession(toSessionKey(sel)),
      'the action shows its failure in the list or as a notice',
    );

    return;
  }

  if (ch === 'r') {
    deps.service.send({ type: 'SPAWN', resume: true });

    return;
  }

  if ((ch === 'y' || ch === 'Y') && sel !== undefined) {
    ignoreRejection(
      deps.actions.yankResume(toSessionKey(sel), ch === 'Y'),
      'the action shows its failure in the list or as a notice',
    );

    return;
  }

  if (ch === 'q' || buf[0] === KEY.ctrlC) {
    deps.quit();
  }
}

import type { Session } from './session';

type BlockedKind = NonNullable<Session['blockedKind']>;

// A cause or a progress figure belongs to one report, so a state change drops both unless it
// brings its own.
export function applySessionState(
  session: Session,
  state: Session['state'],
  blockedKind?: BlockedKind,
): void {
  session.state = state;

  if (state === 'blocked' && blockedKind !== undefined) {
    session.blockedKind = blockedKind;
  } else {
    delete session.blockedKind;
  }

  delete session.progress;
}

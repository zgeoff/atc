import type { Session } from './session';

// A cause or a progress figure belongs to one report, so a state change drops both unless it
// brings its own.
export function applySessionState(
  session: Session,
  state: Session['state'],
  kind?: NonNullable<Session['kind']>,
): void {
  session.state = state;

  if (state === 'blocked' && kind !== undefined) {
    session.kind = kind;
  } else {
    delete session.kind;
  }

  delete session.progress;
}

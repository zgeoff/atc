import type { Session } from './session';

// A restored terminal session also lists in headless mode until its terminal comes back, so only
// the kept mark tells a session that runs its turns headless.
export function isHeadlessSession(session: Pick<Session, 'mode' | 'keptHeadless'>): boolean {
  return session.mode === 'headless' && session.keptHeadless === true;
}

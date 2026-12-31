// A daemon lists in its hello reply the features that a release added
// within its contract major, so a client learns what an older daemon of the
// same contract major lacks without comparing minor versions.
export const DAEMON_FEATURES = [
  'events.read.from-start',
  'daemon.hello.viewer',
  'session.forget.workspace',
  'session.host',
  'full-replay',
  'session.headless',
] as const;

export type DaemonFeature = (typeof DAEMON_FEATURES)[number];

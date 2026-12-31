import type { DaemonFeature } from '../hello/daemon-features';

// Each input field that changes behaviour, added inside a contract major, with the feature a daemon
// must list in its hello answer before a client sends the field. A nested field is a dotted path.
export const FEATURE_INPUT_FIELDS = {
  'events.read': { from: 'events.read.from-start' },
  'session.attach': { replay: 'full-replay' },
  'session.spawn': {
    mode: 'session.headless',
    outputSchema: 'session.headless',
    tools: 'session.headless',
    skills: 'session.headless',
    permissionMode: 'session.headless',
  },
  'session.get': { turn: 'session.headless' },
  'session.submit': { idempotencyKey: 'session.headless', replayOnly: 'session.headless' },
} as const satisfies Readonly<Record<string, Readonly<Record<string, DaemonFeature>>>>;

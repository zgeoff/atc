import { expect, test } from 'bun:test';
import { CONTRACT_MAJOR } from '../light/contract-major';
import { checkDaemon } from './check-daemon';
import type { DaemonCheck } from './check-daemon';

test.each<[string, string, string[], DaemonCheck]>([
  [
    'a matching daemon',
    'atc/7.4.2+lq2x9a',
    [
      'events.read.from-start',
      'daemon.hello.viewer',
      'session.forget.workspace',
      'session.host',
      'full-replay',
      'session.headless',
    ],
    { verdict: 'match', missing: [], added: [] },
  ],
  [
    'an older daemon',
    'atc/6.9.0+lq2x9a',
    ['events.read.from-start'],
    { verdict: 'older', daemonMajor: 6, contractMajor: 7 },
  ],
  [
    'a newer daemon',
    'atc/8.0.0+lq2x9a',
    ['events.read.from-start'],
    { verdict: 'newer', daemonMajor: 8, contractMajor: 7 },
  ],
  [
    'a daemon of the same major that lacks a feature',
    'atc/7.0.3+lq2x9a',
    [],
    {
      verdict: 'match',
      missing: [
        'events.read.from-start',
        'daemon.hello.viewer',
        'session.forget.workspace',
        'session.host',
        'full-replay',
        'session.headless',
      ],
      added: [],
    },
  ],
  [
    'a daemon of the same major that adds a feature',
    'atc/7.9.0+lq2x9a',
    [
      'events.read.from-start',
      'daemon.hello.viewer',
      'session.forget.workspace',
      'session.host',
      'full-replay',
      'session.headless',
      'session.watch',
    ],
    { verdict: 'match', missing: [], added: ['session.watch'] },
  ],
  ['a daemon string with no version', 'atc/dev', [], { verdict: 'unreadable', daemon: 'atc/dev' }],
])(
  'it checks %s that sends no major against contract major 7',
  (_label, daemon, features, expected) => {
    expect(checkDaemon({ daemon, features }, 7)).toStrictEqual(expected);
  },
);

test('it matches a daemon of a later release that sends the same major and lists every feature', () => {
  expect(
    checkDaemon({
      daemon: 'atc/99.0.0+lq2x9a',
      major: CONTRACT_MAJOR,
      features: [
        'events.read.from-start',
        'daemon.hello.viewer',
        'session.forget.workspace',
        'session.host',
        'full-replay',
        'session.headless',
      ],
    }),
  ).toStrictEqual({ verdict: 'match', missing: [], added: [] });
});

test.each<[string, number, DaemonCheck]>([
  ['an older major', 6, { verdict: 'older', daemonMajor: 6, contractMajor: 7 }],
  ['a newer major', 8, { verdict: 'newer', daemonMajor: 8, contractMajor: 7 }],
])('it goes by the major a daemon sends over its version, for %s', (_label, major, expected) => {
  expect(checkDaemon({ daemon: 'atc/7.4.2', major, features: [] }, 7)).toStrictEqual(expected);
});

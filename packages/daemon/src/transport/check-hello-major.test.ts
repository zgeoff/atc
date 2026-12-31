import { expect, test } from 'bun:test';
import { CONTRACT_MAJOR } from '@atcx/contract/light';
import { checkHelloMajor } from './check-hello-major';

test('it accepts a hello of the same contract major from a client on a later release major', () => {
  expect(checkHelloMajor({ client: 'atc/99.0.0', major: CONTRACT_MAJOR }, 'atc/10.0.0')).toBeNull();
});

test.each<[string, Record<string, unknown>, string, string]>([
  [
    'no major',
    { client: 'old-tui', protocol: 14 },
    'old-tui speaks contract major unknown',
    "update the client to the daemon's release and reopen it",
  ],
  [
    'an older major',
    { client: 'old-tui', major: CONTRACT_MAJOR - 1 },
    `old-tui speaks contract major ${CONTRACT_MAJOR - 1}`,
    "update the client to the daemon's release and reopen it",
  ],
  [
    'a newer major',
    { client: 'new-tui', major: CONTRACT_MAJOR + 1 },
    `new-tui speaks contract major ${CONTRACT_MAJOR + 1}`,
    `update the daemon to an atc release that speaks contract major ${CONTRACT_MAJOR + 1}, such as the client's, and restart it`,
  ],
  [
    'a major that is no number',
    { major: '7' },
    'unknown client speaks contract major unknown',
    "update the client to the daemon's release and reopen it",
  ],
])('it refuses a hello with %s, saying which side to update', (_label, params, speaker, remedy) => {
  expect(checkHelloMajor(params, 'atc/9.9.9')).toStrictEqual({
    code: 'protocol_mismatch',
    message: `${speaker}, daemon atc/9.9.9 speaks contract major ${CONTRACT_MAJOR}; ${remedy}`,
    data: { daemonProtocol: 16, daemonMajor: CONTRACT_MAJOR },
  });
});

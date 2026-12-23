import { expect, test } from 'bun:test';
import { CONTRACT_MAJOR } from '@atcx/contract/light';
import { checkHelloMajor } from './check-hello-major';

test('it accepts a hello of the same contract major from a client on a later release major', () => {
  expect(checkHelloMajor({ client: 'atc/99.0.0', major: CONTRACT_MAJOR }, 'atc/10.0.0')).toBeNull();
});

test.each<[string, Record<string, unknown>, string]>([
  [
    'no major',
    { client: 'old-tui', protocol: 14 },
    "update the client to the daemon's release and reopen it",
  ],
  [
    'an older major',
    { client: 'old-tui', major: CONTRACT_MAJOR - 1 },
    "update the client to the daemon's release and reopen it",
  ],
  [
    'a newer major',
    { client: 'new-tui', major: CONTRACT_MAJOR + 1 },
    "update the daemon to the client's release and restart it",
  ],
  [
    'a major that is no number',
    { major: '7' },
    "update the client to the daemon's release and reopen it",
  ],
])('it refuses a hello with %s, saying which side to update', (_label, params, remedy) => {
  expect(checkHelloMajor(params, 'atc/9.9.9')).toStrictEqual({
    code: 'protocol_mismatch',
    message: expect.stringContaining(remedy),
    data: { daemonProtocol: 16, daemonMajor: CONTRACT_MAJOR },
  });
});

test('it names the daemon build and its contract major in the refusal', () => {
  expect(checkHelloMajor({}, 'atc/9.9.9')?.message).toContain(
    `daemon atc/9.9.9 speaks contract major ${CONTRACT_MAJOR}`,
  );
});

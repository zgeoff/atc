import { expect, test } from 'bun:test';
import { buildTargetAccessFromGrants } from '../auth/build-target-access-from-grants';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import { requireTCPRequestContext } from './require-tcp-request-context';

function setupTest() {
  const source = {
    ctx: buildStubDaemonContext({ hasListedPrincipal: (principal) => principal === 'gw' }),
    tcp: {
      verifyHandshake: () => Promise.resolve('fp-1'),
      recordFailure() {},
      recordRefusedPrincipal() {},
    },
    principal: 'gw',
    access: buildTargetAccessFromGrants([]),
  };

  return { source, as: { principal: 'gw', name: undefined } };
}

test.each([
  'daemon.quit',
  'daemon.backup',
  'workspaces.prune',
  'daemon.restarted',
  'fleet.restore',
  'session.auth.revoke',
  'session.auth.rebind',
])('it refuses %s over TCP as owner-only', (method) => {
  const ctx = setupTest();

  expect(() => requireTCPRequestContext(ctx.source, method, ctx.as)).toThrowWithMessage(
    Error,
    `${method} is open to the daemon's owner only`,
  );
});

test.each(['daemon.ping', 'session.list', 'agents.list', 'events.read', 'session.ack'])(
  'it admits %s over TCP from a listed principal',
  (method) => {
    const ctx = setupTest();

    expect(() => requireTCPRequestContext(ctx.source, method, ctx.as)).not.toThrow();
  },
);

import { expect, test } from 'bun:test';
import type { GrantScope } from '@atcx/contract';
import { toSessionID } from '@atcx/contract';
import { buildStubDaemonContext } from '../test-utils/build-stub-daemon-context';
import type { DaemonContext } from '../types';
import { requireGrantedRequestContext } from './require-granted-request-context';

function setupTest() {
  const holder = toSessionID('holder');
  const session = toSessionID('s-1');
  const state = { held: true, isBridgeCurrent: true };

  const requireContext = (
    scopes: readonly GrantScope[],
    method: string,
    overrides: Partial<DaemonContext>,
  ) =>
    requireGrantedRequestContext(
      {
        ctx: buildStubDaemonContext({
          findHeldAtcAccess: () =>
            state.held
              ? {
                  scopes,
                  grant: { target: 'box', targetIdentity: 'remote:a' },
                  parent: null,
                  spawner: null,
                }
              : null,
          canSeeSession: () => true,
          collectSubtree: () => new Set([session]),
          ...overrides,
        }),
        connectionAccess: null,
        bridge: { holder, isCurrent: () => state.isBridgeCurrent },
      },
      method,
      null,
    );

  return { state, session, requireContext };
}

test('it opens a summary read to a grant that holds read', async () => {
  const ctx = setupTest();

  const granted = ctx.requireContext(['read'], 'session.read', {
    loadSessionTranscript: () =>
      Promise.resolve({ path: 'p', page: { rows: [], offset: 0, more: false } }),
  });

  await expect(granted.loadSessionTranscript(ctx.session, null, 50)).resolves.toStrictEqual({
    path: 'p',
    page: { rows: [], offset: 0, more: false },
  });
});

test.each(['session.readFull', 'session.export'])(
  'it refuses %s to a grant that holds read without transcript',
  (method) => {
    const ctx = setupTest();

    expect(() => ctx.requireContext(['read'], method, {})).toThrow(
      expect.objectContaining({ code: 'unauthorized' }),
    );
  },
);

test('it opens a full read to a grant that holds transcript', async () => {
  const ctx = setupTest();

  const granted = ctx.requireContext(['transcript'], 'session.readFull', {
    loadFullTranscript: () => Promise.resolve({ rows: [], cursor: 'c-1', more: false }),
  });

  await expect(granted.loadFullTranscript(ctx.session, null, null, 50)).resolves.toStrictEqual({
    rows: [],
    cursor: 'c-1',
    more: false,
  });
});

test('it refuses the data of a full read whose grant was revoked while the read waited', async () => {
  const ctx = setupTest();

  const granted = ctx.requireContext(['transcript'], 'session.readFull', {
    loadFullTranscript: () => {
      ctx.state.held = false;

      return Promise.resolve({ rows: [], cursor: 'c-1', more: false });
    },
  });

  await expect(granted.loadFullTranscript(ctx.session, null, null, 50)).rejects.toMatchObject({
    code: 'unauthorized',
  });
});

test('it refuses the chunk of an export whose session moved on while the export waited', async () => {
  const ctx = setupTest();

  const granted = ctx.requireContext(['transcript'], 'session.export', {
    exportSessionLog: () => {
      ctx.state.isBridgeCurrent = false;

      return Promise.resolve({ data: '', offset: 0, size: 0, cursor: null });
    },
  });

  await expect(granted.exportSessionLog(ctx.session, null, null)).rejects.toMatchObject({
    code: 'unauthorized',
  });
});

import { expect, test } from 'bun:test';
import type { GrantScope } from '@atcx/contract';
import type { Access, GrantID, OAuthClientID } from '@zgeoff/mcp-auth';
import { toTagged } from '@zgeoff/std';
import type { ATCAuth } from '../auth/open-atc-auth';
import { readBearerScopes } from './read-bearer-scopes';

// One client holds two live grants. The first bearer's grant is revoked, so only the second verifies.
function setupTest() {
  const scopes: readonly GrantScope[] = ['read', 'transcript'];

  const second: Access<GrantScope, null> = {
    kind: 'oauth',
    grantID: toTagged<GrantID>('grant-two'),
    clientID: toTagged<OAuthClientID>('client-one'),
    clientName: 'Night Desk',
    scopes,
    limits: null,
  };

  const auth: Pick<ATCAuth, 'verify'> = {
    verify: (bearer) => {
      const found = bearer === 'second' ? second : null;

      return Promise.resolve(found);
    },
  };

  return { auth, scopes };
}

test('it reads no scopes for a bearer whose grant is revoked while another grant of its client lives', async () => {
  const ctx = setupTest();

  const read = await readBearerScopes(ctx.auth, 'first');

  expect(read).toBeNull();
});

test("it reads the scopes that the bearer's own grant holds", async () => {
  const ctx = setupTest();

  const read = await readBearerScopes(ctx.auth, 'second');

  expect(read).toStrictEqual(ctx.scopes);
});

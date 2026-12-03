import type { GrantScope } from '@atcx/contract';
import type { ATCAuth } from '../auth/open-atc-auth';

// The scopes that this bearer's own grant holds now, or null once the grant is gone. Another grant
// of the same client never answers for it.
export async function readBearerScopes(
  auth: Pick<ATCAuth, 'verify'>,
  bearer: string,
): Promise<readonly GrantScope[] | null> {
  const current = await auth.verify(bearer);

  return current === null ? null : current.scopes;
}

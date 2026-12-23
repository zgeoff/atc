import type { Principal } from '@atc/protocol';
import type { GrantScope } from '@atcx/contract';

// An OAuth challenge header carries this text, and the MCP SDK throws on a double quote, a
// backslash or a character outside printable ASCII there, so the text never holds a client's name.
export function formatScopeRemedy(
  principal: Principal | null,
  scopes: readonly GrantScope[],
): string {
  const missing = [...new Set(scopes)].join(', ');

  return principal?.id.startsWith('service:') === true
    ? `ask the owner to add ${missing} to this client's scopes in the service token file`
    : `ask the owner to approve this connector again with ${missing} ticked`;
}

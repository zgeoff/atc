import { mcpAuthDBFile } from '@atc/config';
import type { GrantID } from '@atc/mcp';
import { toTagged } from '@zgeoff/std';
import { PROCESS_IO } from '../cli/process-io';
import type { ProcessIO } from '../cli/process-io';
import { withMCPAuthAdmin } from '../mcp/with-mcp-auth-admin';

export type GrantsAction =
  | { readonly kind: 'list' }
  | { readonly kind: 'remove'; readonly id: string };

export async function runGrants(
  action: GrantsAction,
  dbPath: string = mcpAuthDBFile,
  io: Pick<ProcessIO, 'print' | 'printError' | 'setExitCode'> = PROCESS_IO,
): Promise<void> {
  await withMCPAuthAdmin(dbPath, async (admin) => {
    if (action.kind === 'remove') {
      const revoked = await admin.grants.revoke(toTagged<GrantID>(action.id));

      if (!revoked) {
        io.printError(`atc auth grant remove: no grant has the ID '${action.id}'`);
        io.setExitCode(1);

        return;
      }

      io.print(`Revoked grant ${action.id}`);

      return;
    }

    const grants = await admin.grants.list();

    if (grants.length === 0) {
      io.print('No grants.');

      return;
    }

    for (const grant of grants) {
      io.print(
        `${grant.grantID}  ${grant.clientName}  ${grant.scopes.join(',')}  last used ${grant.lastUsedAt ?? 'never'}`,
      );
    }
  });
}

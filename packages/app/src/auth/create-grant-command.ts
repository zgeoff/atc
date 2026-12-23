import { define, lazy } from 'gunshi';
import type { CommandContext } from 'gunshi';
import { renderUsage } from 'gunshi/renderer';
import { makeMissingCommandRun, refuseCommandLine } from '../cli/run-command-line';
import type { CommandLineIO } from '../cli/run-command-line';
import type { GrantsAction } from './run-grants';

interface GrantCommandSpec {
  readonly io: CommandLineIO;
  readonly runGrants: (action: GrantsAction) => Promise<void>;
}

const GRANT_ID_ARG = {
  type: 'positional',
  description: 'The grant ID; put -- before one that starts with two dashes',
} as const;

export function createGrantCommand(spec: GrantCommandSpec) {
  return define({
    name: 'grant',
    description: 'List or remove the grants atc mcp --http clients hold',
    subCommands: {
      list: lazy(
        () => async () => {
          await spec.runGrants({ kind: 'list' });
        },
        { name: 'list', description: 'List the grants' },
      ),
      remove: lazy(
        () =>
          define({
            // gunshi leaves what follows `--` out of the positional arguments, so it would
            // refuse an ID there as missing if the ID were required here. The help still
            // shows the ID as required.
            args: { id: { ...GRANT_ID_ARG, required: false } },
            rendering: {
              usage: (ctx) => renderRemoveUsage(ctx),
            },
            run: async (ctx) => {
              const ids = [...ctx.positionals.slice(ctx.commandPath.length), ...ctx.rest];
              const [id] = ids;

              if (id === undefined) {
                await refuseCommandLine(spec.io, ctx, "Positional argument 'id' is required", 1);

                return;
              }

              if (ids.length > 1) {
                await refuseCommandLine(
                  spec.io,
                  ctx,
                  `Give one grant ID, not ${ids.length}: ${ids.join(', ')}`,
                  1,
                );

                return;
              }

              await spec.runGrants({ kind: 'remove', id });
            },
          }),
        {
          name: 'remove',
          description: 'Revoke a grant, so its tokens stop working',
          args: { id: GRANT_ID_ARG },
        },
      ),
    },
    run: makeMissingCommandRun(spec.io),
  });
}

function renderRemoveUsage(ctx: Readonly<CommandContext>): Promise<string> {
  return renderUsage({ ...ctx, args: { ...ctx.args, id: GRANT_ID_ARG } });
}

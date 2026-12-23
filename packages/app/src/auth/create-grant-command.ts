import { define, lazy } from 'gunshi';
import { makeMissingCommandRun, refuseCommandLine } from '../cli/run-command-line';
import type { CommandLineIO } from '../cli/run-command-line';
import type { GrantsAction } from './run-grants';

interface GrantCommandSpec {
  readonly io: CommandLineIO;
  readonly runGrants: (action: GrantsAction) => Promise<void>;
}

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
        () => async (ctx) => {
          // gunshi leaves what follows `--` out of the positional arguments, and a grant ID
          // can start with a dash, which only `--` keeps from reading as short flags.
          const id = ctx.values.id ?? ctx.rest[0];

          if (id === undefined) {
            await refuseCommandLine(spec.io, ctx, "Positional argument 'id' is required", 1);

            return;
          }

          await spec.runGrants({ kind: 'remove', id });
        },
        {
          name: 'remove',
          description: 'Revoke a grant, so its tokens stop working',
          args: {
            id: {
              type: 'positional',
              required: false,
              description: 'The grant ID; put -- before one that starts with a dash',
            },
          },
        },
      ),
    },
    run: makeMissingCommandRun(spec.io),
  });
}

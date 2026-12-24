import { define, lazy } from 'gunshi';
import type { Args } from 'gunshi';
import { makeMissingCommandRun } from '../cli/run-command-line';
import type { CommandLineIO } from '../cli/run-command-line';
import type { ClientsAction } from './run-clients';

interface ClientCommandSpec {
  readonly io: CommandLineIO;
  readonly serverName: string;
  readonly sharedArgs: Args;
  readonly runClients: (
    action: ClientsAction,
    values: Readonly<Record<string, unknown>>,
  ) => Promise<void>;
}

export function createClientCommand(spec: ClientCommandSpec) {
  return define({
    name: 'client',
    description: `List, add, or remove the clients that may connect to ${spec.serverName}`,
    args: spec.sharedArgs,
    subCommands: {
      list: lazy(
        () => async (ctx) => {
          await spec.runClients({ kind: 'list' }, ctx.values);
        },
        { name: 'list', description: 'List the clients', args: spec.sharedArgs },
      ),
      add: lazy(
        () => async (ctx) => {
          await spec.runClients(
            { kind: 'add', name: ctx.values.name, redirectURIs: ctx.values['redirect-uri'] },
            ctx.values,
          );
        },
        {
          name: 'add',
          description: 'Add a client and print its client ID',
          args: {
            name: { type: 'positional', description: 'The client name' },
            'redirect-uri': {
              type: 'string',
              multiple: true,
              required: true,
              description: 'A redirect URI the client returns to; repeat for more',
            },
            ...spec.sharedArgs,
          },
        },
      ),
      remove: lazy(
        () => async (ctx) => {
          await spec.runClients({ kind: 'remove', client: ctx.values.client }, ctx.values);
        },
        {
          name: 'remove',
          description: 'Remove a client and revoke every grant it holds',
          args: {
            client: { type: 'positional', description: 'The client ID, or a name one client has' },
            ...spec.sharedArgs,
          },
        },
      ),
    },
    run: makeMissingCommandRun(spec.io),
  });
}

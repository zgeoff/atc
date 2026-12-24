import { define, lazy } from 'gunshi';
import type { Args } from 'gunshi';
import { makeMissingCommandRun } from '../cli/run-command-line';
import type { CommandLineIO } from '../cli/run-command-line';
import type { PasskeysAction } from './run-passkeys';

interface PasskeyCommandSpec {
  readonly io: CommandLineIO;
  readonly serverName: string;
  readonly sharedArgs: Args;
  readonly runPasskeys: (
    action: PasskeysAction,
    values: Readonly<Record<string, unknown>>,
  ) => Promise<void>;
}

export function createPasskeyCommand(spec: PasskeyCommandSpec) {
  return define({
    name: 'passkey',
    description: `List, enroll, or remove the passkeys the owner signs in to ${spec.serverName} with`,
    args: spec.sharedArgs,
    subCommands: {
      list: lazy(
        () => async (ctx) => {
          await spec.runPasskeys({ kind: 'list' }, ctx.values);
        },
        {
          name: 'list',
          description: 'List the enrolled passkeys',
          args: spec.sharedArgs,
        },
      ),
      enroll: lazy(
        () => async (ctx) => {
          await spec.runPasskeys({ kind: 'enroll', reset: ctx.values.reset === true }, ctx.values);
        },
        {
          name: 'enroll',
          description:
            'Print a one-time token that enrolls a passkey; --reset first removes every passkey',
          args: {
            reset: {
              type: 'boolean',
              description: 'Remove every passkey and browser sign-in first, after losing them',
            },
            ...spec.sharedArgs,
          },
        },
      ),
      remove: lazy(
        () => async (ctx) => {
          await spec.runPasskeys({ kind: 'remove', id: ctx.values.id }, ctx.values);
        },
        {
          name: 'remove',
          description: 'Remove a passkey, such as a lost one',
          args: { id: { type: 'positional', description: 'The passkey ID' }, ...spec.sharedArgs },
        },
      ),
    },
    run: makeMissingCommandRun(spec.io),
  });
}

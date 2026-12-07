import { expect, test } from 'bun:test';
import { oc } from '@orpc/contract';
import { z } from 'zod';
import { collectContractProcedures } from './collect-contract-procedures';

test('#collectContractProcedures names a nested procedure by its dotted path', () => {
  const contract = {
    session: {
      scope: {
        add: oc.input(z.object({ session: z.string() })).output(z.object({})),
      },
    },
  };

  const [procedure] = collectContractProcedures(contract);

  expect([procedure?.method, procedure?.inputKeys]).toStrictEqual([
    'session.scope.add',
    ['session'],
  ]);
});

test('#collectContractProcedures throws on a procedure that stacks input schemas, naming it', () => {
  const contract = {
    session: {
      spawn: oc
        .input(z.object({ cwd: z.string() }))
        .input(z.object({ name: z.string() }))
        .output(z.object({})),
    },
  };

  expect(() => collectContractProcedures(contract)).toThrowWithMessage(
    Error,
    /^session\.spawn stacks 2 schemas/u,
  );
});

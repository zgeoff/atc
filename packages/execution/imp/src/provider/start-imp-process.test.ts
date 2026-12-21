import { expect, test } from 'bun:test';
import { createFakeClock } from '@zgeoff/testing/clock';
import type { ImpHost } from '../port/imp-host';
import type { ImpCommandRun } from '../port/imp-port';
import { ImpPortError } from '../port/imp-port-error';
import { startImpProcess } from './start-imp-process';

function setupTest() {
  let end: Awaited<ImpCommandRun['ended']> = { kind: 'exit', code: 0 };
  const logged: string[] = [];

  const host: ImpHost = {
    name: 'atc-s1',
    harnesses: 0,
    renewTimer: null,
    suspending: false,
    isIdle: null,
    log: (line) => {
      logged.push(line);
    },
    sleepRefusals: new Set(),
  };

  return {
    logged,
    endWith: (next: Awaited<ImpCommandRun['ended']>) => {
      end = next;
    },
    start: () =>
      startImpProcess(
        { startCommand: () => ({ ended: Promise.resolve(end), kill: () => {} }) },
        host,
        {
          host: 's1',
          bin: 'claude',
          args: ['-p'],
          cwd: '/work',
          env: {},
          withheldEnv: [],
          stdin: '',
        },
        {
          dropSysAdmin: false,
          timing: { killGraceMs: 10, clock: createFakeClock() },
          openReporter: () => {
            throw new Error('the turn asks for no relay');
          },
        },
      ),
  };
}

test('it marks a process whose exec connection closed as lost, since it may still run', async () => {
  const ctx = setupTest();

  ctx.endWith({
    kind: 'lost',
    error: new ImpPortError('CONNECTION_CLOSED', 'exec connection closed (1006)'),
  });

  const exit = await ctx.start().exited;

  expect(exit).toStrictEqual({ exitCode: null, lost: true });
});

test('it ends a process impd refused to start with no exit code and not lost', async () => {
  const ctx = setupTest();

  ctx.endWith({ kind: 'lost', error: new ImpPortError('NOT_FOUND', 'no imp atc-s1') });

  const exit = await ctx.start().exited;

  expect(exit).toStrictEqual({ exitCode: null });
});

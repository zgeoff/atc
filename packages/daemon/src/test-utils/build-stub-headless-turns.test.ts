import { expect, test } from 'bun:test';
import type { TurnReading } from '@atc/plugin-api';
import { buildMockTurnRequest } from '@atc/plugin-api/test-utils/build-mock-turn-request';
import { buildStubHeadlessTurns } from './build-stub-headless-turns';

function setupTest() {
  const stub = buildStubHeadlessTurns();

  return {
    stub,
    startTurn: (prompt: string) => {
      const request = buildMockTurnRequest({
        cwd: '/work/a',
        directory: '/state/sessions/s1',
        prompt,
      });

      const plan = stub.headless.planTurn(request);

      const handle = stub.startProcess({
        host: 's1',
        bin: plan.bin,
        args: plan.args,
        cwd: request.cwd,
        env: plan.env,
        withheldEnv: [],
        stdin: plan.stdin,
      });

      return { handle, reader: stub.headless.createTurnReader(request) };
    },
  };
}

test('it records each turn with its request and process spec', () => {
  const ctx = setupTest();

  ctx.startTurn('first');

  expect(ctx.stub.turns.map((turn) => [turn.request, turn.spec])).toStrictEqual([
    [
      buildMockTurnRequest({ cwd: '/work/a', directory: '/state/sessions/s1', prompt: 'first' }),
      {
        host: 's1',
        bin: 'stub-harness',
        args: [],
        cwd: '/work/a',
        env: {},
        withheldEnv: [],
        stdin: 'first',
      },
    ],
  ]);
});

test('it reads back each reading a turn writes, and nothing from another line', () => {
  const ctx = setupTest();
  const started = ctx.startTurn('first');
  const readings: TurnReading[] = [];

  started.handle.onLine((line) => {
    readings.push(...started.reader.readLine(line));
  });

  ctx.stub.turns[0]?.writeReading({ kind: 'output', text: 'working' });
  ctx.stub.turns[0]?.writeLine('not a reading');
  expect(readings).toStrictEqual([{ kind: 'output', text: 'working' }]);
});

test('it ends the next turn with the end it was given and exits it 0', async () => {
  const ctx = setupTest();

  ctx.stub.endNextTurnWith({ kind: 'done' });

  const started = ctx.startTurn('first');
  const readings: TurnReading[] = [];

  started.handle.onLine((line) => {
    readings.push(...started.reader.readLine(line));
  });

  expect({ readings, exit: await started.handle.exited }).toStrictEqual({
    readings: [{ kind: 'end', end: { kind: 'done' } }],
    exit: { exitCode: 0 },
  });
});

test("it reports the end it was given for a turn's bare exit", () => {
  const ctx = setupTest();

  ctx.stub.endBareExitsWith({ kind: 'done' });

  expect(ctx.startTurn('first').reader.readExit()).toStrictEqual({ kind: 'done' });
});

test("it reports no end for a turn's bare exit when given none", () => {
  const ctx = setupTest();

  expect(ctx.startTurn('first').reader.readExit()).toBeNull();
});

test('it exits a killed turn with no exit code and marks it killed', async () => {
  const ctx = setupTest();
  const started = ctx.startTurn('first');

  started.handle.kill();

  expect({
    exit: await started.handle.exited,
    killed: ctx.stub.turns[0]?.isKilled(),
  }).toStrictEqual({
    exit: { exitCode: null },
    killed: true,
  });
});

test('it ends a lost turn with no exit code, marked lost', async () => {
  const ctx = setupTest();
  const started = ctx.startTurn('first');

  ctx.stub.turns[0]?.lose();

  const exit = await started.handle.exited;

  expect(exit).toStrictEqual({ exitCode: null, lost: true });
});

test('it keeps a killed turn running until the turn exits it, once killed exits are held', async () => {
  const ctx = setupTest();

  ctx.stub.holdKilledExits();

  const started = ctx.startTurn('first');

  started.handle.kill();

  const afterKill = await Promise.race([started.handle.exited, Promise.resolve('running')]);

  ctx.stub.turns[0]?.exit(0);

  expect({ afterKill, exit: await started.handle.exited }).toStrictEqual({
    afterKill: 'running',
    exit: { exitCode: 0 },
  });
});

test('it throws from the next process start the error it was given', () => {
  const ctx = setupTest();

  ctx.stub.throwOnNextTurn(new Error('spawn failed'));

  expect(() => ctx.startTurn('first')).toThrowWithMessage(Error, 'spawn failed');
});

test('it answers each turn by its index once it starts', async () => {
  const ctx = setupTest();
  const waited = ctx.stub.waitForTurn(1);

  ctx.startTurn('first');
  ctx.startTurn('second');

  const turn = await waited;

  expect(turn.request.prompt).toBe('second');
});

test('it plans each later turn with the files it was given', () => {
  const ctx = setupTest();

  ctx.stub.planFiles({ 'schema.json': '{}' });

  expect(
    ctx.stub.headless.planTurn(
      buildMockTurnRequest({ cwd: '/work/a', directory: '/state/sessions/s1', prompt: 'first' }),
    ).files,
  ).toStrictEqual({ 'schema.json': '{}' });
});

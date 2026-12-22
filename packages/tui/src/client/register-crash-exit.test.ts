import { expect, test } from 'bun:test';
import { run } from '@zgeoff/testing/process';

test.each([
  { crash: 'an uncaught exception', step: "throw new Error('the late step failed');" },
  {
    crash: 'an unhandled rejection',
    step: "void Promise.reject(new Error('the late step failed'));",
  },
])('it restores the terminal, prints the error and exits 1 on $crash', async (row) => {
  const script = `
    const { registerCrashExit } = await import('./register-crash-exit.ts');

    registerCrashExit(() => console.log('restored'));

    setTimeout(() => { ${row.step} }, 0);
    setTimeout(() => {}, 2000);
  `;

  const result = await run([process.execPath, '-e', script], { cwd: import.meta.dir });

  expect(result).toStrictEqual({
    exitCode: 1,
    stdout: 'restored\n',
    stderr: expect.stringContaining('the late step failed'),
  });
});

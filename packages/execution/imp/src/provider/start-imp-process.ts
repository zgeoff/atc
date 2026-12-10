import { createLineFeed } from '@atc/core';
import type { LineFeed } from '@atc/core';
import type { ProcessHandle, ProcessSpec } from '@atc/plugin-api';
import { buildGuestEnv } from '../guest-atc/build-guest-env';
import { buildHomeRelativeCommand } from '../guest-atc/build-home-relative-command';
import type { ImpHost } from '../port/imp-host';
import type { ImpCommandRun, ImpPort } from '../port/imp-port';

// A running turn counts as a harness, so a sleep that checks for idle refuses while it runs. The
// lease stays when it ends, since the headless session that ran it still holds the imp.
export function startImpProcess(
  port: Pick<ImpPort, 'startCommand'>,
  host: ImpHost,
  spec: ProcessSpec,
  dropSysAdmin: boolean,
): ProcessHandle {
  const command = buildHomeRelativeCommand([spec.bin, ...spec.args], spec.cwd);
  const feed = createLineFeed();

  host.harnesses += 1;

  const run = port.startCommand(
    host.name,
    {
      argv: command.argv,
      cwd: command.cwd,
      env: buildGuestEnv(spec.env),
      stdin: new TextEncoder().encode(spec.stdin),
      ...(spec.requireBroker === true ? { require: ['broker'] } : {}),
      ...(dropSysAdmin ? { dropSysAdmin: true } : {}),
    },
    feed.write,
  );

  return {
    onLine: feed.onLine,
    kill: run.kill,
    exited: waitForImpExit(run, feed, host),
  };
}

// A start impd refused, such as one whose broker was not ready, and a lost connection both end
// with no exit code; only the log says which.
async function waitForImpExit(
  run: ImpCommandRun,
  feed: LineFeed,
  host: ImpHost,
): Promise<{ exitCode: number | null }> {
  const ended = await run.ended;

  feed.end();

  host.harnesses -= 1;

  if (ended.kind === 'exit') {
    return { exitCode: ended.code };
  }

  host.log?.(
    `atc lost a headless turn's process on imp ${host.name} (${ended.error.code}: ${ended.error.message})`,
  );

  return { exitCode: null };
}

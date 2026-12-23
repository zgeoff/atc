import type { Endpoints } from '@wringer/core';
import { openDaemonConnection } from './open-daemon-connection.ts';
import { parseRunEndpoints } from './run-endpoints.ts';

// A spawn with a prompt is a headless one, which a script reaches only through `session.spawn`:
// `atc_session_spawn` takes no mode.
interface SessionSpawn {
  readonly name: string;
  readonly prompt?: string;
}

export async function createSession(
  endpoints: Endpoints,
  spawn: SessionSpawn,
): Promise<{ id: string; name: string }> {
  const run = parseRunEndpoints(endpoints);

  using client = await openDaemonConnection(run.socket);

  const input =
    spawn.prompt === undefined
      ? { cwd: run.home, name: spawn.name }
      : { cwd: run.home, name: spawn.name, mode: 'headless' as const, prompt: spawn.prompt };

  const answer = await client.procedures.session.spawn(input);

  return { id: answer.session.id, name: answer.session.name };
}

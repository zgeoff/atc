import type { Endpoints } from '@wringer/core';
import { openDaemonConnection } from './open-daemon-connection.ts';
import { parseRunEndpoints } from './run-endpoints.ts';

interface HeadlessSpawn {
  readonly name: string;
  readonly prompt: string;
}

// A script reaches a headless session only through `session.spawn`: `atc_session_spawn` takes no mode.
export async function createHeadlessSession(
  endpoints: Endpoints,
  input: HeadlessSpawn,
): Promise<{ id: string; name: string }> {
  const run = parseRunEndpoints(endpoints);

  using client = await openDaemonConnection(run.socket);

  const answer = await client.procedures.session.spawn({
    cwd: run.home,
    name: input.name,
    mode: 'headless',
    prompt: input.prompt,
  });

  return { id: answer.session.id, name: answer.session.name };
}

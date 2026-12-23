import type { Endpoints } from '@wringer/core';
import { collectNamedSessions } from './collect-named-sessions.ts';
import { openDaemonConnection } from './open-daemon-connection.ts';
import { parseRunEndpoints } from './run-endpoints.ts';

export async function removeSession(
  endpoints: Endpoints,
  name: string,
): Promise<{ forgotten: string[] }> {
  const run = parseRunEndpoints(endpoints);

  using client = await openDaemonConnection(run.socket);

  const listed = await client.procedures.session.list({});

  const named = collectNamedSessions(listed.sessions, name);

  for (const session of named) {
    // A kill without stopOnly removes a session with no terminal, such as a headless one, and the
    // forget after it then finds no session.
    if (session.alive) {
      await client.procedures.session.kill({ session: session.id, stopOnly: true });
    }

    await client.procedures.session.forget({ session: session.id });
  }

  return { forgotten: named.map((session) => session.id) };
}

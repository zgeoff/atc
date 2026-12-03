import { realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { WringerError } from '@wringer/core';
import type { Endpoints } from '@wringer/core';
import { isInsideFolder } from './is-inside-folder.ts';
import { openDaemonConnection } from './open-daemon-connection.ts';
import { parseRunEndpoints } from './run-endpoints.ts';

export async function checkDaemon(endpoints: Endpoints): Promise<{ socket: string }> {
  const run = parseRunEndpoints(endpoints);

  const root = await realpath(run.root);
  const socketFolder = await realpath(dirname(run.socket));

  const socket = join(socketFolder, basename(run.socket));

  if (!isInsideFolder(root, socket)) {
    throw new WringerError('check-failed', {
      message: `the daemon socket ${socket} is outside the run's home ${root}`,
    });
  }

  using client = await openDaemonConnection(run.socket);

  await client.procedures.session.list({});

  return { socket: run.socket };
}

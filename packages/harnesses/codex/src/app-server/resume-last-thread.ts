import type { MessageBridgeHost } from '@atc/plugin-api';
import { buildModelParams } from './build-model-params';
import type { AppServerConnection } from './create-app-server-connection';
import { probeEphemeralThread } from './probe-ephemeral-thread';

export interface LastThreadResume {
  readonly conn: AppServerConnection;
  readonly bridge: {
    readonly session: string;
    readonly host: MessageBridgeHost;
    readonly model?: string;
  };
  readonly failed: string | null;
  readonly previous: string | null;
  readonly probeTimeoutMs: number;
}

// A move that happened while the bridge was disconnected skipped the probe, so a failed resume
// checks for an ephemeral thread and goes back to the last thread that resumed.
export async function resumeLastThread(resume: LastThreadResume): Promise<string | null> {
  const failed = resume.failed;
  const previous = resume.previous;

  if (failed === null || previous === null || previous === failed) {
    return null;
  }

  const ephemeral = await probeEphemeralThread(resume.conn, failed, resume.probeTimeoutMs);

  if (!ephemeral) {
    return null;
  }

  resume.bridge.host.log(
    `codex app server: session ${resume.bridge.session} went back to thread ${previous}, because thread ${failed} is ephemeral`,
  );

  await resume.conn.sendRequest('thread/resume', {
    threadId: previous,
    excludeTurns: true,
    ...buildModelParams(resume.bridge.model),
  });

  return previous;
}

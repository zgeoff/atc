import {
  OperationError,
  createImpClient,
  openExecSession,
  openReverseForward,
  waitForOperation,
} from '@impz/client';
import type { Changed, ExecOutcome, ExecSessionOptions, ImpClient, Operation } from '@impz/client';
import type { Clock } from '@zgeoff/std';
import { systemClock } from '@zgeoff/std';
import invariant from 'tiny-invariant';
import { match } from 'ts-pattern';
import { z } from 'zod';
import type { ImpdOutput } from '../impd/impd-procedure';
import { requireImpdVersion } from '../impd/require-impd-version';
import type {
  ImpCommand,
  ImpCommandResult,
  ImpCommandRun,
  ImpPort,
  ImpSessionOutcome,
  ImpSessionRequest,
} from '../port/imp-port';
import { ImpPortError } from '../port/imp-port-error';
import { openCommandInChunks } from './open-command-in-chunks';
import { openGatedSocket } from './open-gated-socket';
import { openRelay } from './open-relay';
import { requireGuestScratchDir } from './require-guest-scratch-dir';
import { toBrokerGrant } from './to-broker-grant';
import { toCommandError } from './to-command-error';
import { toImpIdentity } from './to-imp-identity';
import { toImpLease } from './to-imp-lease';
import { toImpSecret } from './to-imp-secret';
import { toImpView } from './to-imp-view';
import { watchSocketLiveness } from './watch-socket-liveness';

type ImpdInfo = Pick<ImpdOutput<'system.info'>, 'version' | 'guest' | 'identity' | 'features'>;

interface ImpClientPortOptions {
  readonly url: string;
  readonly readToken: () => string | null;
  readonly clock?: Pick<Clock, 'now' | 'schedule'>;
}

// Reading impd's status report is slow, so one read answers version, scratch folder and
// issuer checks for this long. Those values change only when impd is replaced.
const INFO_MAX_AGE_MS = 30_000;

export function createImpClientPort(options: ImpClientPortOptions): ImpPort {
  const url = options.url;
  const readToken = options.readToken;
  const clock = options.clock ?? systemClock;
  let client: Readonly<{ token: string | null; client: ImpClient }> | null = null;

  let info: Readonly<{
    token: string | null;
    at: number;
    read: Promise<ImpdInfo>;
  }> | null = null;

  const loadClient = (): ImpClient => {
    const token = readToken();

    if (client === null || client.token !== token) {
      client = {
        token,
        client: createImpClient({ url, ...(token === null ? {} : { token }) }),
      };
    }

    return client.client;
  };

  const tryCall = async <T>(call: (impClient: ImpClient) => Promise<T>): Promise<T> => {
    try {
      return await call(loadClient());
    } catch (error) {
      throw toPortError(error);
    }
  };

  const tryReadToken = (): string | null | ImpPortError => {
    try {
      return readToken();
    } catch (error) {
      return toPortError(error);
    }
  };

  const readInfo = (): Promise<ImpdInfo> => {
    const token = tryReadToken();

    if (token instanceof ImpPortError) {
      return Promise.reject(token);
    }

    const at = clock.now();
    const held = info;

    if (held !== null && held.token === token && at - held.at < INFO_MAX_AGE_MS) {
      return held.read;
    }

    const read = (async (): Promise<ImpdInfo> => {
      try {
        return await tryCall((impClient) => impClient.system.info());
      } catch (error) {
        if (info?.token === token && info.at === at) {
          info = null;
        }

        throw error;
      }
    })();

    info = { token, at, read };

    return read;
  };

  return {
    verifyVersion: async () => {
      const read = await readInfo();

      requireImpdVersion(read.version);
    },

    readGuestScratchDir: async () => {
      const read = await readInfo();

      return requireGuestScratchDir(read);
    },

    readIssuer: async () => {
      const read = await readInfo();

      return read.identity?.issuer ?? null;
    },

    readIdentity: async () => {
      const identity = await tryCall((impClient) => impClient.tokens.whoami());

      return toImpIdentity(identity);
    },

    readSecrets: async () => {
      const secrets = await tryCall((impClient) => impClient.secrets.list());

      return secrets.map((secret) => toImpSecret(secret));
    },

    verifyGrantScopes: async () => {
      const read = await readInfo();

      if (read.features?.grantScopes !== true) {
        throw new ImpPortError(
          'IMPD_OUTDATED',
          `impd ${read.version} lacks the grantScopes feature, so it would grant a github-app secret for every repo the installation covers`,
          { version: read.version, feature: 'grantScopes' },
        );
      }
    },

    readGrants: async (name) => {
      const grants = await tryCall((impClient) => impClient.grants.listNames({ name }));

      return [...grants];
    },

    readGrantDetails: async (name) => {
      const grants = await tryCall((impClient) => impClient.grants.list({ name }));

      return grants.map((grant) => toBrokerGrant(grant));
    },

    // A scope goes with filter null when no filter is given, so a grant made again drops any
    // filter an earlier grant left.
    createGrant: async (name, secret, scope, filter) => {
      const input =
        scope === undefined && filter === undefined
          ? { name, secret }
          : {
              name,
              secret,
              ...(scope === undefined
                ? {}
                : {
                    scope: {
                      kind: scope.kind,
                      owner: scope.owner,
                      repositories: scope.repositories,
                    },
                  }),
              filter: filter ?? null,
            };

      await tryCall((impClient) => impClient.grants.add(input));
    },

    // impd answers NOT_FOUND for a missing imp or secret as well as a missing grant, so only a
    // missing grant counts as already revoked.
    removeGrant: async (name, secret) => {
      try {
        await tryCall((impClient) => impClient.grants.remove({ name, secret }));

        return true;
      } catch (error) {
        if (
          error instanceof ImpPortError &&
          error.code === 'NOT_FOUND' &&
          isMissingGrant(error.data)
        ) {
          return false;
        }

        throw error;
      }
    },

    readImp: async (name, signal) => {
      try {
        const callOptions = signal === undefined ? {} : { signal };

        const imp = await tryCall((impClient) => impClient.imps.get({ name }, callOptions));

        return toImpView(imp);
      } catch (error) {
        if (error instanceof ImpPortError && error.code === 'NOT_FOUND') {
          return null;
        }

        throw error;
      }
    },

    createImp: async (spec) => {
      const imp = await tryCall(async (impClient) => {
        const created = await impClient.imps.create({
          name: spec.name,
          ...(spec.image === undefined ? {} : { image: spec.image }),
          ...(spec.memoryMib === undefined ? {} : { memoryMib: spec.memoryMib }),
          ...(spec.maxMemoryMib === undefined ? {} : { maxMemoryMib: spec.maxMemoryMib }),
        });

        const ended = await waitForChange(impClient, created, `the create of imp ${spec.name}`);

        invariant(ended !== null && ended.impID !== null, 'a create names its imp');

        return impClient.imps.get({ name: ended.impID });
      });

      return toImpView(imp);
    },

    acquireLease: async (name, label, ttlSeconds) => {
      const lease = await tryCall((impClient) =>
        impClient.leases.acquire({ name, label, ttlSeconds }),
      );

      return toImpLease(lease);
    },

    renewLease: async (name, label, ttlSeconds) => {
      const lease = await tryCall((impClient) =>
        impClient.leases.renew({ name, label, ttlSeconds }),
      );

      return toImpLease(lease);
    },

    releaseLease: async (name, label) => {
      const result = await tryCall((impClient) => impClient.leases.release({ name, label }));

      return result.released;
    },

    suspendImp: async (name) => {
      await tryCall(async (impClient) => {
        const changed = await impClient.imps.sleep({ name });

        await waitForChange(impClient, changed, `the sleep of imp ${name}`);
      });
    },

    destroyImp: async (name) => {
      await tryCall(async (impClient) => {
        const changed = await impClient.imps.remove({ name });

        await waitForChange(impClient, changed, `the removal of imp ${name}`);
      });
    },

    // The exec WebSocket answers only after it opens, so nothing reaches the
    // handlers before this returns.
    openSession: (request, handlers, gate) => {
      const token = tryReadToken();

      // A token that cannot be read ends the connection the way impd's
      // refusal of a token does, without dialing impd.
      if (token instanceof ImpPortError) {
        return {
          outcome: Promise.resolve({ kind: 'unauthorized' }),
          write: () => {},
          resize: () => {},
          sendSignal: () => {},
          close: () => {},
        };
      }

      const session = openExecSession({
        baseUrl: url,
        token,
        start: buildExecStart(request),
        onStarted: (started) => {
          handlers.onStarted({ created: started.created, output: started.output });
        },
        onOutput: (_channel, data) => {
          handlers.onOutput(data);
        },
        connect: (socketURL, headers) =>
          watchSocketLiveness(openGatedSocket(socketURL, headers, gate), clock),
      });

      return {
        outcome: waitForSessionOutcome(session.outcome),
        write: (data) => {
          session.sendStdin(data);
        },
        resize: (cols, rows) => {
          session.resize(cols, rows);
        },
        sendSignal: (signal) => {
          session.sendSignal(signal);
        },
        close: () => {
          session.stop();
        },
      };
    },

    writeReadOnlyFile: async (name, path, content) => {
      const written = await tryCall((impClient) => impClient.files.write({ name, path, content }));

      return written.path;
    },

    // A command's exec WebSocket carries the token in its headers, as a
    // session connection's does, so the command needs no exec ticket from
    // impd before it opens.
    runCommand: (name, command) => {
      const token = tryReadToken();

      if (token instanceof ImpPortError) {
        return Promise.reject(token);
      }

      return runCommandInChunks(url, token, name, command);
    },

    // A turn can run for minutes with no output, so its socket gets the liveness pings a
    // session's does.
    startCommand: (name, command, onStdout, gate) => {
      const token = tryReadToken();

      if (token instanceof ImpPortError) {
        return { ended: Promise.resolve({ kind: 'lost', error: token }), kill: () => {} };
      }

      const started = openCommandInChunks({
        url,
        token,
        name,
        command,
        onOutput: (channel, data) => {
          if (channel === 'stdout') {
            onStdout(data);
          }
        },
        connect: (socketURL, headers) =>
          watchSocketLiveness(openGatedSocket(socketURL, headers, gate), clock),
      });

      const state = { isKilledEarly: false };

      return {
        ended: waitForCommandEnd(started.outcome, () => state.isKilledEarly),

        // A command that has not started yet has no process to signal, so its socket closes.
        kill: (signal = 'SIGTERM') => {
          if (started.session.isStarted()) {
            started.session.sendSignal(signal);
          } else {
            state.isKilledEarly = true;

            started.stop();
          }
        },
      };
    },

    openReverseForward: (name, guestPath, onConnection) => {
      const token = tryReadToken();

      if (token instanceof ImpPortError) {
        return {
          listening: Promise.reject(token),
          ended: Promise.resolve({ kind: 'failed', code: token.code, message: token.message }),
          stop: () => {},
        };
      }

      const forward = openReverseForward({
        baseUrl: url,
        token,
        name,
        guest: { network: 'unix', path: guestPath },

        // The client reuses the headers of the listening socket for every
        // guest connection relay, so each socket reads the token afresh. A
        // token that cannot be read dials without one, which impd refuses.
        connect: (socketURL, headers) => {
          const { authorization: _, ...rest } = headers;
          const current = tryReadToken();

          return watchSocketLiveness(
            new WebSocket(socketURL, {
              headers:
                typeof current === 'string'
                  ? { ...rest, authorization: `Bearer ${current}` }
                  : rest,
            }),
            clock,
          );
        },
        onConnection: (accept) => {
          onConnection(openRelay(accept));
        },
      });

      return {
        listening: waitForListening(forward.listening),
        ended: forward.ended,
        stop: () => {
          forward.stop();
        },
      };
    },
  };
}

function toPortError(error: unknown): ImpPortError {
  if (error instanceof ImpPortError) {
    return error;
  }

  // impd's refusals arrive as errors carrying impd's code and data.
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
    const data: unknown = 'data' in error ? error.data : undefined;

    return new ImpPortError(error.code, error.message, data);
  }

  const message = error instanceof Error ? error.message : String(error);

  return new ImpPortError('UNREACHABLE', message);
}

// The data of impd's refusal to remove a grant it does not hold, as against
// a missing imp or secret.
const MISSING_GRANT_SCHEMA = z.object({ kind: z.literal('grant') });

function isMissingGrant(data: unknown): boolean {
  return MISSING_GRANT_SCHEMA.safeParse(data).success;
}

const CHANGED_SCHEMA = z.object({ operationID: z.string().nullable(), state: z.string() });

// impd answers a change as soon as its work is stored, so the change is done only once its operation
// has ended.
async function waitForChange(
  client: ImpClient,
  changed: Changed<unknown>,
  work: string,
): Promise<Operation | null> {
  // The impz client checks no answer. A plain error counts as no answer, so the caller keeps its
  // record of an imp that impd may have changed.
  if (!CHANGED_SCHEMA.safeParse(changed).success) {
    throw new Error(`impd answered ${work} with no operation`);
  }

  if (changed.operationID === null) {
    invariant(
      changed.state === 'succeeded',
      'impd names the operation of a change it goes on with',
    );

    return null;
  }

  try {
    return await waitForOperation(client, changed.operationID);
  } catch (error) {
    if (error instanceof OperationError) {
      throw error;
    }

    // impd took the work, so a refusal to say how it goes, such as a 404 for the operation, tells
    // nothing about the imp. A plain error keeps that refusal's code from the caller.
    const detail = error instanceof Error ? error.message : String(error);

    throw new Error(`impd took ${work}, and did not say how it ended: ${detail}`, { cause: error });
  }
}

function buildExecStart(request: ImpSessionRequest): ExecSessionOptions['start'] {
  if (request.kind === 'attach') {
    return {
      name: request.name,
      session: request.session,
      cols: request.cols,
      rows: request.rows,
      wake: request.wake,
      ...(request.resumeFrom === undefined ? {} : { resumeFrom: request.resumeFrom }),
    };
  }

  return {
    name: request.name,
    session: request.session,
    argv: request.argv,
    tty: true,
    env: request.env,
    cwd: request.cwd,
    cols: request.cols,
    rows: request.rows,
    ...(request.resumeFrom === undefined ? {} : { resumeFrom: request.resumeFrom }),
    ...(request.require === undefined ? {} : { require: request.require }),
    ...(request.dropSysAdmin === true ? { dropSysAdmin: true } : {}),
  };
}

async function waitForSessionOutcome(outcome: Promise<ExecOutcome>): Promise<ImpSessionOutcome> {
  const ended = await outcome;

  return match(ended)
    .returnType<ImpSessionOutcome>()
    .with({ kind: 'local_error' }, (failed) => ({
      kind: 'local_error',
      detail: failed.error instanceof Error ? failed.error.message : String(failed.error),
    }))
    .with({ kind: 'unauthorized' }, () => ({ kind: 'unauthorized' }))
    .otherwise((other) => other);
}

async function runCommandInChunks(
  url: string,
  token: string | null,
  name: string,
  command: ImpCommand,
): Promise<ImpCommandResult> {
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];

  const started = openCommandInChunks({
    url,
    token,
    name,
    command,
    onOutput: (channel, data) => {
      (channel === 'stderr' ? stderr : stdout).push(data);
    },
    connect: (socketURL, headers) => new WebSocket(socketURL, { headers }),
  });

  const ended = await started.outcome;

  if (ended.kind !== 'exit') {
    throw toCommandError(ended);
  }

  return { code: ended.code, stdout: mergeChunks(stdout), stderr: mergeChunks(stderr) };
}

function mergeChunks(chunks: readonly Uint8Array[]): Uint8Array {
  const merged = Buffer.concat(chunks);

  return new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength);
}

// A command killed before impd started it ran nothing, so it ends as a kill does, with no code.
async function waitForCommandEnd(
  outcome: Promise<ExecOutcome>,
  isKilledEarly: () => boolean,
): Promise<Awaited<ImpCommandRun['ended']>> {
  const ended = await outcome;

  if (ended.kind === 'exit') {
    return { kind: 'exit', code: ended.code };
  }

  return isKilledEarly()
    ? { kind: 'exit', code: null }
    : { kind: 'lost', error: toCommandError(ended) };
}

async function waitForListening(listening: Promise<unknown>): Promise<void> {
  await listening;
}

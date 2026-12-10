import type { ExecOutcome } from '@impz/client';
import { match } from 'ts-pattern';
import { ImpPortError } from '../port/imp-port-error';

// These error codes match the ones impd's own client reports for the same endings.
export function toCommandError(ended: Exclude<ExecOutcome, { kind: 'exit' }>): ImpPortError {
  return match(ended)
    .returnType<ImpPortError>()
    .with(
      { kind: 'failed' },
      (failed) => new ImpPortError(failed.code ?? 'EXEC_ERROR', failed.message, failed.data),
    )
    .with(
      { kind: 'unauthorized' },
      () => new ImpPortError('UNAUTHORIZED', 'impd rejected the token'),
    )
    .with(
      { kind: 'unreachable' },
      (failed) => new ImpPortError('UNREACHABLE', `cannot reach impd (${failed.detail})`),
    )
    .with(
      { kind: 'detached' },
      (failed) => new ImpPortError('DETACHED', `detached from the session (${failed.reason})`),
    )
    .with(
      { kind: 'closed', closeCode: 1012 },
      () => new ImpPortError('RESTARTING', 'impd is restarting'),
    )
    .with(
      { kind: 'closed' },
      (failed) =>
        new ImpPortError('CONNECTION_CLOSED', `exec connection closed (${failed.reason})`),
    )
    .with(
      { kind: 'bad_message' },
      (failed) => new ImpPortError('BAD_MESSAGE', `bad message from impd: ${failed.detail}`),
    )
    .with({ kind: 'local_error' }, () => new ImpPortError('LOCAL_ERROR', 'an output handler threw'))
    .exhaustive();
}

import { truncateDetail } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';

export function buildBlockedEvent(
  base: Readonly<AdapterEvent>,
  message: string | undefined,
  kind?: NonNullable<AdapterEvent['blocked']>['kind'],
): AdapterEvent {
  return {
    ...base,
    kind: 'blocked',
    ...(kind === undefined ? {} : { blocked: { kind } }),
    ...(message === undefined || message === ''
      ? {}
      : { message, detail: truncateDetail(message) }),
  };
}

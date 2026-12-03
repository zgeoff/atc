import { truncateDetail } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';

export function buildErrorEvent(
  base: Readonly<AdapterEvent>,
  failure: string | undefined,
): AdapterEvent {
  return {
    ...base,
    kind: 'error',
    ...(failure === undefined || failure === ''
      ? {}
      : { message: failure, detail: truncateDetail(failure) }),
  };
}

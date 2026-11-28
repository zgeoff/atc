import { truncateDetail } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';

export function buildBlockedEvent(
  base: Readonly<AdapterEvent>,
  message: string | undefined,
  blockedKind?: AdapterEvent['blockedKind'],
): AdapterEvent {
  return {
    ...base,
    kind: 'blocked',
    ...(blockedKind === undefined ? {} : { blockedKind }),
    ...(message === undefined || message === ''
      ? {}
      : { message, detail: truncateDetail(message) }),
  };
}

import { truncateDetail } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';

export function buildDoneEvent(
  base: Readonly<AdapterEvent>,
  lastMessage: string | undefined,
): AdapterEvent {
  return {
    ...base,
    kind: 'done',
    ...(lastMessage === undefined || lastMessage === ''
      ? {}
      : { detail: truncateDetail(lastMessage), result: lastMessage }),
  };
}

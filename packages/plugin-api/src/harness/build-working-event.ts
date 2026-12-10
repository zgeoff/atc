import { truncateDetail } from '@atc/core';
import type { AdapterEvent } from '@atc/protocol';

export const PROMPT_PREVIEW_LENGTH = 80;

export function buildWorkingEvent(
  base: Readonly<AdapterEvent>,
  prompt: string | undefined,
): AdapterEvent {
  const preview = prompt === undefined ? '' : prompt.slice(0, PROMPT_PREVIEW_LENGTH);

  return {
    ...base,
    kind: 'working',
    ...(preview === '' ? {} : { message: preview, detail: truncateDetail(preview) }),
  };
}

import { AtcError } from '@atcx/contract/light';
import { toSettledResult } from '@zgeoff/std';

export async function trySendRequest(
  send: () => Promise<Readonly<Record<string, unknown>>>,
  id: string,
): Promise<unknown> {
  const result = await toSettledResult(send());

  const answer =
    result.status === 'fulfilled' ? { ok: result.value } : { error: toRefusal(result.reason) };

  return JSON.parse(JSON.stringify(answer).replaceAll(id, '<id>'));
}

function toRefusal(error: unknown): unknown {
  if (!(error instanceof AtcError)) {
    throw error;
  }

  return {
    code: error.code,
    message: error.message,
    data: Object.keys(error.data).length === 0 ? null : error.data,
  };
}

import type { DaemonClient } from '@atc/protocol/client';
import type { DaemonEvent } from '@atcx/contract';
import { ignoreRejection } from '@zgeoff/std';

interface StubTapOptions {
  readonly notices?: boolean;
}

export async function startStubTap(
  client: DaemonClient,
  session: string,
  options: StubTapOptions = {},
) {
  const messages: Extract<DaemonEvent, { ev: 'InboxMessage' }>[] = [];
  const notices: Extract<DaemonEvent, { ev: 'InboxNotice' }>[] = [];
  const closed: Extract<DaemonEvent, { ev: 'InboxClosed' }>[] = [];

  // An ack that a closing connection never answers changes nothing the
  // caller reads.
  const sendAck = async (method: string, message: unknown) => {
    try {
      await client.sendRequest(method, { session, message });
    } catch {}
  };

  client.onEvent = (event) => {
    if (event.ev === 'InboxMessage') {
      messages.push(event);

      ignoreRejection(
        sendAck('message.ack', event.message),
        'sendAck drops a refusal, and the test checks the message it was for',
      );
    }

    if (event.ev === 'InboxNotice') {
      notices.push(event);

      ignoreRejection(
        sendAck('notice.ack', event.message),
        'sendAck drops a refusal, and the test checks the message it was for',
      );
    }

    if (event.ev === 'InboxClosed') {
      closed.push(event);
    }
  };

  const tapParams = options.notices === true ? { session, notices: true } : { session };

  await client.sendRequest('session.tap', tapParams);

  return { messages, notices, closed };
}

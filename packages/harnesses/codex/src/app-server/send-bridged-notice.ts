import type { BridgedNotice } from '@atc/plugin-api';
import { buildTurnParams } from './build-turn-params';
import type { AppServerConnection } from './create-app-server-connection';
import { isOverload } from './is-overload';
import { isRefusal } from './is-refusal';
import { NOTICE_PREFIX } from './notice-prefix';
import { renderAtcAnswer } from './render-atc-answer';
import type { TurnSendContext } from './turn-send-context';

export interface NoticeSend {
  readonly conn: AppServerConnection;
  readonly thread: string;
  readonly notice: BridgedNotice;

  readonly resend: () => Promise<void>;
}

export async function sendBridgedNotice(context: TurnSendContext, send: NoticeSend): Promise<void> {
  const sendID = `${NOTICE_PREFIX}${send.notice.id}`;

  // Saved before the send, so a bridge that loses the answer, or stops before the ack, looks for
  // the notice in this thread instead of sending it again.
  context.unconfirmed.setThread(sendID, send.thread);

  try {
    await send.conn.sendRequest('turn/start', {
      threadId: send.thread,
      input: [{ type: 'text', text: renderAtcAnswer(send.notice), text_elements: [] }],
      clientUserMessageId: sendID,
      ...buildTurnParams(context.turnSettings),
    });
  } catch (error) {
    if (isOverload(error)) {
      context.unconfirmed.removeMessages([sendID]);

      context.host.log(
        `codex app server: the App Server is overloaded; notice ${send.notice.id} stayed queued (${error.message})`,
      );

      const again = await context.waitOutOverload(send.conn);

      if (again) {
        await send.resend();
      }

      return;
    }

    if (isRefusal(error)) {
      context.host.log(
        `codex app server: the App Server refused notice ${send.notice.id} (${error.message})`,
      );

      await context.host.ackNotice(send.notice.id);

      context.unconfirmed.removeMessages([sendID]);

      return;
    }

    context.host.log(`codex app server: notice ${send.notice.id} stayed queued (${String(error)})`);
    context.dropConnection(send.conn);

    return;
  }

  context.resetOverload();

  await context.host.ackNotice(send.notice.id);

  context.unconfirmed.removeMessages([sendID]);
}

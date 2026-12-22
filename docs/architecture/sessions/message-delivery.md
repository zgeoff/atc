# Message delivery

When the daemon accepts a message, it saves it in a durable inbox for the recipient session. A
bridge can acknowledge the handoff. You can tell from the stored status whether a message is
eligible for delivery or has been acknowledged and is waiting for an outcome. The daemon records the
outcome separately when the agent answers or the message ends without an answer. A sending session
can receive the outcome in its own conversation.

```mermaid
flowchart LR
    Send["Send request"] --> Queued["Queued message"]
    Queued --> Bridge["Recipient bridge"]
    Bridge -->|Acknowledgement| Delivered["Delivered message"]
    Queued -->|Settlement before acknowledgement| Final["Answered or unanswered message"]
    Delivered -->|Answer, failure, or exit| Final
    Final -->|Read by message ID| Read["Message read"]
    Final -->|Sending session recorded| Notice["Answer notice"]
    Notice --> Sender["Sender bridge"]
```

A tap is a bridge's subscription to messages waiting in the inbox. A sending session can receive the
stored outcome in an answer notice.

See [Request authority](../access/request-authority.md) for which callers can reach a session. See
[Session recovery](./recovery.md) for how the daemon brings sessions back.

## Inbox

Use `atc send` or `atc_message_send` to queue a message through the daemon that owns the recipient.
The daemon derives the sender label from caller identity. A local caller cannot use a display name
to stand in for a session or connector identity. The daemon returns a message ID once it has stored
the message as `queued`. On a replay with an idempotency key, you can get the same ID with the
message's current status. See [request idempotency](../requests/idempotency.md) for when a retry can
replay.

The daemon refuses a new send to a missing or hidden session as `no_such_session` and returns
`session_dead` if the session has neither a PTY nor a non-exited headless state. It returns
`unsupported` when the adapter cannot take messages or when the agent reported startup, the grace
period elapsed, and a tap has yet to attach. If the tap drops while the same launch stays live, the
daemon still accepts messages so they can wait for the bridge to return.

The store keeps the atc session ID and, when known, the agent's conversation ID. A bridge bound to a
session can pick up queued messages by either ID, so a resumed conversation can keep its inbox even
under a different atc session ID. Use only the atc session ID for a tap opened under scoped access,
because two sessions that share a conversation can have different grants. Keep that limit when you
check message ownership for scoped acknowledgements and reads.

When a session changes conversation, the daemon moves its messages to the new conversation ID, along
with the old conversation's messages to sessions no longer listed. A message addressed to another
listed session stays, because that session may still be on the old conversation.

## Acknowledgements

When the daemon drains the inbox, it offers the tap the oldest unclaimed message it read. For
messages with the same send time, it uses insertion order. Keep claims with the subscription so a
read in progress when a tap is replaced cannot pass its results to the replacement. The replacement
reads the messages still marked `queued` for itself.

For a socket tap, the daemon checks both that the connection still holds the subscription and that
the session owns the message. A session relay refuses stale bindings before applying their requests.
Commit the change to `delivered` with its trail entry so a failed trail write leaves the message
queued. If a socket tap repeats a valid acknowledgement, the daemon returns the stored status and
records delivery only once. Acknowledging a message, attaching a tap or sending another message can
trigger the next drain.

## Agent bridges

The Claude Code tap acknowledges after it writes the message to the mod's input stream. The mod can
append it to the running turn or submit a prompt. The mod retries delivery if the turn ends before
taking a step with the appended message. Keep that retry in the mod because the tap may have
acknowledged the message. A relay-backed reporter can save a settlement report in its outbox for the
tap to retry on reconnect. When a relay-backed reporter returns `delivered`, you know it handed off
the report. Read the message to see what the daemon stored.

The Codex bridge with `appServer` acknowledges after the App Server accepts the turn. If the App
Server is overloaded, the message stays queued for retry. If the App Server gives a definitive
refusal, the bridge can settle the message as `unanswered` before acknowledgement. If the connection
drops before the bridge knows whether the App Server accepted the turn, the bridge checks the
thread's stored turns for the durable message ID before taking more messages. The bridge recovers
acknowledgements and outcomes from those turns and skips resubmission for messages the thread
accepted. If the current thread's history has no record of a delivered message, the bridge settles
it as `unanswered` with `not_started`.

After a thread switch, the bridge checks the old thread for sends whose acceptance it recorded as
uncertain. The bridge settles messages from turns still in progress as `unanswered` with
`thread_switched`. If the old thread never accepted a message, the message can stay queued for the
new thread. If the bridge gets an invalid-request error reading the old thread's history, it settles
those uncertain sends as `unanswered` with `thread_switched`. If the history read fails temporarily,
the bridge pauses delivery until another recovery attempt.

## Answers and notices

To use the agent's `answer` tool, give it non-empty text and a message the running turn still
carries. An agent can use a successful turn's final reply to answer messages the turn has seen and
still carries after any explicit answers. The bridge can report an unanswered outcome if a turn
fails or a prompt never starts. The daemon applies a report to the named messages that the reporting
session owns and that are still unsettled. Keep the first settlement on repeat reports and late
acknowledgements so neither can replace an answer or reopen an unanswered message. Apply a turn's
report as one store update so a caller with a held read can see the whole group that the reply
answered.

Use `atc_message_get` to read the stored outcome even after delivery has stopped. A held read can
return on a status change, so you can get `delivered` while waiting for an answer. You get a settled
message at once and `bad_args` for a missing or invisible message. The answer view can include the
visible messages that share the same answering turn.

When the daemon records a sending session on the message, it queues the answer notice in the same
store update that settles the message. The daemon keeps pending notices under the sender's atc ID
and sends them only to taps that opt in. A sender that exited can pick up pending notices when its
tap returns. Acknowledge the notice separately from the original message so a session can send a
message to itself and receive both under the same ID. When the notice reaches the conversation, the
receiving turn gets the outcome and owes no answer.

## Session exit

When the daemon confirms exit, it settles delivered messages as `unanswered` with `session_ended`
and leaves queued messages for a later process. The daemon can settle queued messages too when it
removes a session permanently. The daemon skips this cleanup if another session sharing the
conversation meets the send check for liveness. If a socket tap acknowledges a message after
confirmed exit, the daemon can run the same cleanup again for that message.

On restart the daemon settles delivered messages for local sessions in the stored fleet without
putting the messages back in the inbox. If the stored fleet has a non-exited remote session sharing
the conversation, the daemon limits settlement to the local atc session ID. If the daemon only loses
contact with a remote process, it can leave its delivered messages for the bridge to settle after
reconnecting because exit is still unconfirmed.

# Message delivery

When the daemon accepts a message, it saves it in a durable inbox for the recipient session. A
bridge can acknowledge the handoff, and the daemon records the outcome separately when the agent
answers or the message ends without an answer. The stored status distinguishes messages eligible for
delivery from those awaiting settlement after acknowledgement. A sending session can receive the
outcome in its own conversation.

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

A tap is a bridge's subscription to messages waiting in the inbox. An answer notice carries the
stored outcome for a sending session.

[Request authority](../access/request-authority.md) covers which callers can reach a session.
[Session recovery](./recovery.md) covers how the daemon brings sessions back.

## Inbox

`atc send` and `atc_message_send` enqueue through the daemon that owns the recipient. The daemon
derives the sender label from caller identity, so a display name supplied by a local caller does not
stand in for a session or connector identity. The daemon returns a message ID once it has stored the
message as `queued`. A keyed replay can return the same ID with its current status. See
[request idempotency](../requests/idempotency.md) for the rules that decide whether a retry can
replay.

The daemon refuses a new send to a missing or hidden session as `no_such_session` and returns
`session_dead` if the session has neither a PTY nor a non-exited headless state. It returns
`unsupported` when the adapter cannot take messages or when the agent reported startup, the grace
period elapsed, and a tap has yet to attach. While the same launch stays live, a dropped tap leaves
sends open so messages can wait for the bridge to return.

The store keeps the atc session ID and, when known, the agent's conversation ID. A session-bound
bridge can pick up queued messages by either ID, so a resumed conversation can inherit its inbox
even under a different atc session ID. A tap opened under scoped access uses the atc ID alone,
because two sessions that share a conversation can have different grants. Preserve that limit on
scoped acknowledgements and on ownership of the requested message in scoped reads.

## Acknowledgements

A drain offers the tap the oldest unclaimed message it read, breaking ties in send time by insertion
order. Claims live with the subscription, so a read that overlaps a tap replacement cannot leak its
results to the replacement. The replacement reads for itself from the messages still marked
`queued`.

For a socket tap, the daemon checks both that the connection still holds the subscription and that
the session owns the message. A session relay refuses stale bindings before applying their requests.
The transition to `delivered` commits with its trail entry, so a failed trail write leaves the
message queued. A valid repeat acknowledgement from a socket tap returns the stored status without
recording another delivery. An acknowledgement can trigger the next drain, but attaching a tap or
sending another message can trigger one too.

## Agent bridges

The Claude Code tap acknowledges after it writes the message to the mod's input stream. The mod can
append it to the running turn or submit a prompt. The mod retries delivery if the turn ends before
taking a step with the appended message. That retry belongs to the mod because the tap may already
have acknowledged the message. A relay-backed reporter can save a settlement report in its outbox
for the tap to retry on reconnect. A relay-backed reporter's `delivered` confirms the report
handoff, while the message read shows what the daemon stored.

The Codex bridge with `appServer` acknowledges after the App Server accepts the turn. Overload
leaves the message queued for retry. A definitive refusal can settle it as `unanswered` before
acknowledgement. If the connection drops before acceptance is known, the bridge matches the durable
message ID against the thread's stored turns before taking more messages. That lets it recover
acknowledgements and outcomes without resubmitting a message the thread took. Current-thread
recovery settles a delivered message missing from that history as `unanswered` with `not_started`.
After a thread switch, the bridge checks sends recorded as uncertain against their old thread.
Old-thread recovery settles messages from turns still in progress as `unanswered` with
`thread_switched`. A message the old thread did not take can stay queued for the new one. An
invalid-request error from the old history read settles those sends as `unanswered` with
`thread_switched`. A temporary history failure holds delivery for another recovery attempt.

## Answers and notices

The agent's `answer` tool requires non-empty text and a message the running turn still carries. A
successful turn's final reply can answer messages the turn has seen and still carries after any
explicit answers. A failed turn or a prompt that never starts can report an unanswered outcome. The
daemon applies a report to the named messages that the reporting session owns and that are still
unsettled. The first settlement wins, so a repeat report or a late acknowledgement cannot replace an
answer or reopen an unanswered message. Apply a turn's report as one store update so a held read can
see the whole group that the reply answered.

`atc_message_get` reads the stored outcome even after delivery has stopped. A held read can return
on a status change, so a caller waiting for an answer can get `delivered` first. A settled message
returns at once. A missing or invisible message returns `bad_args`. The answer view can include the
visible messages that share the same answering turn.

When the daemon records a sending session on the message, it queues the answer notice in the same
store update that settles the message. Pending notices belong to the sender's atc ID, and a tap must
opt in to receive them. An exited sender can pick them up when its tap returns. Its acknowledgement
is separate from the original message's acknowledgement, so a session can send a message to itself
and receive both under the same ID. A notice that reaches the conversation carries an outcome, so
the receiving turn owes no answer.

## Session exit

On confirmed exit, cleanup settles delivered messages as `unanswered` with `session_ended` and
leaves queued messages for a later process. Permanent session removal can settle queued messages
too. The daemon skips this cleanup if another session sharing the conversation meets the send check
for liveness. A socket acknowledgement after confirmed exit can run the same cleanup again for a
newly acknowledged message.

On restart the daemon settles delivered messages for local sessions in the stored fleet without
putting the messages back in the inbox. If the stored fleet has a non-exited remote session sharing
the conversation, startup cleanup limits settlement to the local atc session ID. Losing contact with
a remote process does not itself prove exit, so the daemon can leave its delivered messages for the
bridge to settle after reconnecting.

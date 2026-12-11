# Event delivery

After a disconnect, you can read session activity from the daemon's durable event trail. Page reads,
the fleet stream, and MCP webhooks all read from that trail. A cursor marks how far a reader has
moved through the retained events, and the gateway keeps a separate position for each daemon. The
webhook worker saves a position for each subscription and can advance it even when the receiver
misses a delivery.

```mermaid
flowchart LR
    activity["Session activity and daemon restarts"] --> trail["Daemon event trail"]
    trail --> reads["Event page reads"]
    reads --> merge["Gateway page merge"]
    reads --> consumers["Fleet reads, stream, and webhook worker"]
    merge --> consumers
```

A cursor marks the position after which a read resumes. The gateway ties each daemon's position to
its incarnation, which identifies the daemon registration behind that position. See
[daemon routing](./daemon-routing.md) for daemon identity and
[request authority](../access/request-authority.md) for who can read on behalf of the user.

## The daemon event trail

The daemon stores hook and turn events, notes, message and notice state changes, and restart results
in SQLite. The daemon shows only classified events and omits heartbeats when you read the trail, so
row IDs can have gaps even before pruning. The daemon keeps a restart event and its result in the
same transaction. Have waiting readers query the stored rows again when they receive a wake signal.
Record the signal's counter before querying so a write between the query and the wait can wake the
reader.

The local `atc events` feed starts with a snapshot and follows live broadcasts without a trail
cursor. A broadcast can go out even when its trail write fails, as with a restart announcement.

The daemon prunes the trail by age. It keeps the rows with the newest stored timestamps for each atc
ID or agent session ID still in the saved fleet. A cursor survives deletion of its row because
resumed reads compare row IDs. The daemon returns what still follows the cursor and does not report
rows lost to pruning.

## Event pages

A daemon read without a starting position returns a window of the newest matching rows in row order.
A direct daemon read with `from: 'start'` begins at the oldest retained match. With a cursor, the
daemon reads only rows after that position. It returns `bad_args` for a malformed cursor or one of
the wrong kind. An empty reply keeps the input position, or returns the position before the first
row when there was no cursor. Treat timestamps as display and merge inputs. The daemon uses row IDs
for progress even when the clock moves back.

Keep visibility checks on the read and on its reply, because a session can leave a caller's reach
while the read waits. An owner can follow an agent session across atc IDs after a restore. A
restricted read matches the recorded atc IDs of sessions within reach and keeps those IDs on the
returned events, because sessions on different targets can share an agent session ID. Daemon restart
rows have no session and stay outside restricted reads.

The MCP tool `atc_events_read` can fetch note and answer text after reading a page. The daemon
checks the text lookup against the row's kind and the caller's reach. The gateway identifies the
source daemon in each text handle it gives the tool because the merged cursor tracks progress across
the fleet. If the tool cuts the page to stay within its text or time budget, it indicates that more
events remain and returns the cursor of the last event it kept so the next read can resume there.

## Gateway cursors

The gateway merges the heads of the daemon pages by timestamp, breaking ties by daemon name and
keeping each daemon's row order. A daemon that recovers can return an older timestamp on a later
page. Advance each daemon's position through the events the gateway returns from its page. If a
nonempty page contributes no rows, keep a position just before its first row so a fresh window
cannot skip it. Each emitted event carries the merged position reached at that event as well as its
original daemon position.

On a fleet-wide read, the gateway lists a daemon whose initial read fails as `unavailable` and keeps
any prior position. If the merged page is empty and the read can wait, the gateway waits on daemons
that returned event pages and can return as soon as one supplies events. Read the cursor alongside
the list of unavailable daemons. `more` reflects only the pages the gateway could read.

The gateway records a null position for a daemon that was unavailable on the first read for that
cursor. On a successful recovery read, the gateway reads the daemon's latest window and reports the
daemon as `started`, adding `truncated` if it finds older retained matches outside that window. For
a daemon absent from the cursor, the gateway starts at its newest position and reports it as
`started`. Preserve this distinction so a first-read outage can recover recent events without
replaying history for a daemon added later. The gateway drops positions for daemons removed from the
registry. It returns `bad_args` for an invalid merged cursor, a different session filter, or a stale
incarnation on a daemon still registered.

## Fleet stream

The gateway's `events.stream` reads pages as the caller and yields any events from each page before
reading the next. Without a resume position it reads through the newest windows and discards that
initial backlog. On reconnect, the gateway gives `Last-Event-ID` precedence over the request cursor.
Give each event item its own cursor as the stream ID so a disconnect halfway through a page resumes
after the last item received. When the daemon status lists change, the stream emits a status item
with the page cursor after any events it yields from that page.

The stream pauses before reading again after an empty page with unavailable daemons, and ends if the
event read rejects its cursor. The fleet router checks current access where available, including
after an idle page and before yielding events. The HTTP route refuses extra streams for a principal
with `too_many_streams` and closes a stream whose bearer fails revalidation. The gateway client
retries a dropped stream on a retryable failure with its last event ID and calls its token supplier
again when configured with one.

## Webhook subscriptions

The HTTP MCP server owns the stored subscription and its position. The server keys each subscription
by the subscribing client, callback URL, and event type. When a client refreshes a live
subscription, the server updates the signing secret and expiry and keeps the stored position. To
start a subscription from a supplied cursor, `events/subscribe` requires a trail read with that
cursor to succeed. With no cursor, it reads through the latest windows to start after the backlog it
found. The server refuses unknown event types, nonempty `arguments`, and invalid webhook settings.
It verifies a callback with a signed challenge and accepts only a successful response that echoes
the challenge. It reuses recent verification for the same client and URL. The sender requires HTTPS,
checks resolved addresses against its public-address policy, pins the connection to a checked
address, and refuses redirects so the callback cannot send it elsewhere.

The worker resumes from the stored position and reads as the subscriber. For a live subscription, it
advances past events of other types and settled deliveries, then saves the cursor of a fully
processed page. Keep a failed trail read distinct from a failed post. The worker can process events
on a page during a partial outage. If the page is empty and lists an unavailable daemon, the worker
waits before reading again from the stored position. The worker ends the subscription when a trail
read returns `bad_args`.

The worker settles an event after a successful post. On HTTP `410`, it ends the subscription if the
expiry still matches the expiry it read before the attempt. On HTTP `413` or after exhausting
retries, it settles the event as failed so the next event can go out. Stop or loss of read access
can cut delivery short before the worker saves the position. The worker rechecks a missing grant
before removing the subscription because token rotation can briefly leave it without read access.

The worker rereads the subscription and checks access before each attempt, so a retry uses the
secret from a live refresh. The event ID comes from the original event, and the webhook ID combines
that identity with the subscription. Keep those IDs stable when a replay changes only the merged
cursor. A crash after a receiver accepts a post but before the worker saves its position can repeat
the post. The receiver can deduplicate by webhook ID and use its own saved cursor to read missed
events while the trail retains them.

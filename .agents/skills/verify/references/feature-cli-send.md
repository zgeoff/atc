# cli-send

A script sends a session a message with `atc send`, and reads it back, or waits for its answer, with
`atc message get`. The script reads each exit code to see how the message ended.

## Sub-features

- Send: `atc send <session> <text>` queues the message, prints its id, and tells on stderr the
  idempotency key it used. The session is a name or an id.
- Sender: a send from a script has the sender kind `local` and the name `atc-send`; `--from <name>`
  sets the name.
- Wait: `--wait` waits for the answer, or for the message to end unanswered, up to `--timeout`
  seconds, and exits with a code for each outcome. `atc send --help` lists the codes.
- Read: `atc message get <id> --json` prints the message with its status, such as `queued`,
  `delivered`, `answered` or `unanswered`. With `--wait`, it waits as a send does.
- Unanswered: when a session stops while it holds a delivered message, the message ends unanswered,
  with the reason `session_ended`.
- Refusals: a send to a session with no live process exits with `session_dead` on stderr, and one to
  a name no session has with `no_such_session`.
- Answered: the agent answers through its `answer` tool or its turn's output. Can't be driven: the
  stand-in never answers.

## How a user reaches it

- `atc send` and `atc message get` in a shell or a script.

## How to drive it

Spawn a session, then send to it, from the default sender and from a named one:

```wringer
bun verify action spawn-session --name wv-send
bun verify cli run -- send wv-send "check the hangar"
bun verify cli run -- send wv-send "ring the bell" --from cron
bun verify cli run -- send wv-send "anyone there" --wait --timeout 1
```

Read each message with `bun verify cli run -- message get <id> --json`, using the id that the send
printed in `data.stdout`. Then run `bun verify action stop-session --name wv-send`, and read the
waited message again with `--wait --timeout 5`. The `messages` table shows each message's stored
status:

```wringer
bun verify db query "select id, status, text, sender from messages"
```

## Gotchas

- A `--wait` on a live stand-in always ends at its timeout, since the stand-in never answers.
- Only a message the session took before it stopped ends as `session_ended`; one still `queued`
  stays queued.

# session-messages

An agent sends another session a message with `atc_message_send`, through `atc mcp`. atc hands the
message to the session's agent, and the sender reads its status, and later its answer, with
`atc_message_get`.

## Sub-features

- Send: `atc_message_send` takes a session id and a `text`, and returns the message's id in
  `structuredContent.message`, with the status `queued`.
- Delivery: the session's `atc tap` takes the message, and its status turns `delivered`. The
  stand-in prints each message it takes on its screen as one JSON line.
- Get: `atc_message_get` gives the message's text, its session, its sender and its status, and the
  answer once there is one.
- Answer: the agent answers through its `answer` tool, or with its turn's output. Can't be driven:
  the stand-in never answers.
- Refusals: a send to a session that has exited, or whose agent takes no messages, is refused with a
  code in `structuredContent.code`.

## How a user reaches it

- An agent with `atc mcp` registered, in its tool calls.

## How to drive it

Spawn a session in the run's home with `atc_session_spawn`, as the
[mcp-fleet-tools map](feature-mcp-fleet-tools.md) says, and note its id. Then:

- send with
  `bun verify mcp call atc_message_send --server atc --args '{"session":"<id>","text":"check the hangar"}'`;
- read it with `atc_message_get` and `{"message":"<message id>"}`;
- read the session's screen with `atc_terminal_read`, and find the tap's line with the text.

Read the stored message before and after:

```wringer
bun verify db query "select id, status, text, sender from messages where text = 'check the hangar'"
```

## Gotchas

- A get right after the send can still show `queued`, before the tap takes the message. Run it again
  a second later.
- The raw envelope escapes the quotes of the tap's line, as `\"text\":\"check the hangar\"`.

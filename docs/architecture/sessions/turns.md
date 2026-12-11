# Session turns

The daemon tracks a prompt and its outcome as a numbered turn within a session. Terminal turns use
reports from adapters that report turns. In headless mode, the daemon takes work from a queue and
starts a process for the turn. A turn can end before its process goes away, so handing the
conversation to another process takes its own coordination.

```mermaid
flowchart TD
    Submit["Numbered submission"] --> Queue["Queued turn"]
    Queue -->|Matching prompt report| Terminal["Running terminal turn"]
    Typed["Prompt reported without a matching submission"] --> Terminal
    Queue -->|Stored queue head, no run held| Headless["Running headless turn"]
    Terminal -->|Agent report or terminal cleanup| End["Stored turn end"]
    Headless -->|Provider exit result, stop, or launch failure| End
    Queue -->|Settled without running| End
```

The agent session ID identifies the conversation that a new process can resume. The atc session
keeps its own identity and turn numbers across mode changes.

[Agent integration](agent-integration.md) covers how reports reach the daemon.
[Terminal attachment](terminal-attachment.md) covers the clients that share the terminal.
[Message delivery](message-delivery.md) covers messages sent through the inbox.

## Turn admission

The daemon reserves a turn number and a place in memory before awaiting the store, so concurrent
submissions take numbers in admission order. A failed queue write removes the pending entry and can
leave a gap in the numbers. Headless dispatch waits for the queue head to be stored, even if a later
entry is ready. Keep the store write ahead of dispatch so a keyed `session.submit` can replay the
stored effect without sending the prompt again. See
[request idempotency](../requests/idempotency.md).

The daemon queues the headless spawn's prompt. A terminal spawn leaves its initial prompt to the
agent's reporting path. A headless submit returns the number after the queue write, while raw
`session.input` to a headless session schedules the prompt without waiting for storage.

A submit to a stopped session kept in headless mode reopens it. A terminal session with no terminal
handle refuses input with `session_dead`. The daemon checks target capabilities and, for headless
input, plugin folders before admitting the prompt. It checks headless execution again at dispatch,
so an accepted turn can still fail to start. See [execution targets](../execution/targets.md).

## Terminal prompts

Keep the terminal input queue separate from prompt matching. The input queue serializes caller input
and menu writes. For an adapter that reports turns, `session.submit` stores the turn before writing
the line. The agent's prompt report takes the oldest matching entry, allowing for paste markers,
whitespace at the edges, line endings, and truncated reports. A prompt the user types can reach the
agent ahead of a submitted line, so an unmatched report gets its own number. Adapters without turn
reports still receive input and return no turn number.

A write belongs to the terminal it was prepared for. For `session.submit`, recheck the terminal and
adapter-supported permission prompts before each write step. Enter can accept the highlighted
option, so a submit at that prompt fails with `permission_pending`. If either check fails after the
daemon queues a turn, the daemon attempts to settle it as `process_lost`.

Agent reports settle the running terminal turn as `done` or `agent_error`. If another prompt arrives
first, the daemon closes the previous turn as `done` because its end report was missed. When
terminal process cleanup runs, the daemon settles the running and queued terminal turns as `stopped`
for a stop or `process_lost` for an unexpected loss.

## Headless runs

The daemon holds the run through launch preparation and any wait for the provider's exit result. The
adapter plans the launch and reads its output for that turn. The daemon passes the known
conversation ID so the agent can resume it, and uses the ID reported at startup for later turns. The
launch waits for the turn's files to reach the execution host. If a stop arrives during setup, keep
the run held until the pending setup finishes and skip process launch for the closed turn.

The daemon accepts the first end reported by the adapter and ignores later readings. It normally
records that end when the provider returns an exit result. If the stream has no end, the reader can
infer one from what it saw. Otherwise an exit code of zero becomes `no_result` and any other exit
result becomes `process_lost`. A launch failure settles the turn and lets the queue advance. Result
text and reported usage belong to the turn. Conversation totals carry into a resumed turn and
survive a run that reports no totals, unless the reader reports that the conversation restarted.

When `session.kill` stops a headless session, the session becomes exited and the daemon settles the
running turn with an end already reported or with `stopped`. If a run is held, the daemon settles
queued turns as `stopped`. The daemon clears the current turn token at settlement so the departing
process loses access to the turn's session store. Keep the run held while the provider's exit result
is pending, so a later submit waits in the queue.

## Mode handoffs

Both handoffs check resumability and require an agent session ID. The local adapter checks
resumability, while the daemon uses the captured ID as evidence for a remote session because the
transcript lives on the execution host. A failed resumability check returns `session_dead`. See
[transcripts](transcripts.md).

`session.eject` requires a terminal handle, headless support, the target's kill and headless
capabilities, and usable plugin folders. The daemon clears the terminal handle and switches mode
before killing the terminal, so a late exit callback cannot mark the headless session exited. It
settles the running terminal turn as `stopped`. Eject answers without waiting for the handoff prompt
to queue. A session-end report or timeout releases that prompt. Ordinary submits can use the
headless queue as soon as the mode changes.

`session.adopt` checks terminal support, target auth policy and plugin folders before stopping the
headless run. When adoption initiates the stop, the daemon also settles prompts that arrive while
the stopped run is still held, so they cannot start as that run releases. An adoption that finds a
stop already in progress waits on that stop with its original queue policy. Terminal setup can still
fail after the stop, including if access changes while setup waits. A successful launch resumes the
conversation in a terminal under the same atc session ID.

## Stored ends

Use the stored turn to read an outcome. `session.get` reads a requested number or the highest stored
number, which can be a queued turn while an earlier one runs. The store commits the end with its
`turn.ended` event and any updated conversation totals, so a repeated end cannot replace the outcome
or add another event. For headless ends, the daemon submits this write before the resulting fleet
update. A write failure is logged, so the live session status can move ahead of the stored end.

When the daemon abandons a headless run for shutdown, it leaves the unfinished turn for restore to
settle. When restore registers a session from its saved record, it closes unfinished turns as
`process_lost` and continues numbering above the highest stored turn. The stored queue gives restore
turns to settle without replaying their prompts. See [session recovery](recovery.md).

# Session turns

The daemon tracks a prompt and its outcome as a numbered turn within a session. For terminal turns,
the daemon uses reports from adapters that support turn reporting. In headless mode, the daemon
launches processes for queued turns, though some turns end without a process. A turn can end while
its process still runs. When handing off the conversation, account for the process as well as the
turn.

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

The daemon reserves a turn number and a place in the in-memory queue before awaiting the store, so
concurrent submissions get numbers in admission order. If the queue write fails, the daemon removes
the pending entry, which can leave a gap in the numbers. In headless mode, the daemon waits until
the first entry in the queue is stored, even if a later entry is ready. Store the turn before
dispatch so a keyed `session.submit` retry can return the same turn number without resending the
prompt. See [request idempotency](../requests/idempotency.md).

When spawning a headless session, the daemon queues the prompt. When spawning a terminal session,
the daemon relies on agent reporting for the initial prompt. A headless submit returns the turn
number after the queue write. With raw `session.input` to a headless session, the daemon schedules
the prompt without waiting for storage.

When a caller submits to a stopped session still in headless mode, the daemon reopens the session.
The daemon refuses input with `session_dead` if a terminal session has no terminal handle. The
daemon checks target capabilities and, for headless input, plugin folders before admitting the
prompt. It checks headless execution again at dispatch, so an accepted turn can still fail to start.
See [execution targets](../execution/targets.md).

## Terminal prompts

Keep the terminal input queue separate from prompt matching. The input queue serializes caller input
and menu writes. For an adapter that reports turns, `session.submit` stores the turn before writing
the line. The daemon uses the oldest entry that matches the agent's prompt report, allowing for
paste markers, whitespace at the edges, line endings, and truncated reports. A user can type a
prompt that reaches the agent ahead of a submitted line, so the daemon gives an unmatched report its
own turn number. Adapters without turn reporting still receive input and return no turn number.

Keep each write tied to the terminal it was prepared for. For `session.submit`, recheck the terminal
and adapter-supported permission prompts before each write step. Because Enter can accept the
highlighted option, the daemon rejects a submit at that prompt with `permission_pending`. If either
check fails after the daemon queues a turn, the daemon attempts to settle it as `process_lost`.

The daemon uses agent reports to settle the running terminal turn as `done` or `agent_error`. If
another prompt arrives before the end report, the daemon treats the report as missed and closes the
previous turn as `done`. During terminal process cleanup, the daemon settles the running and queued
terminal turns as `stopped` for a stop or `process_lost` for an unexpected loss.

## Headless runs

The daemon holds the run through launch preparation and any wait for the provider's exit result. The
adapter plans the launch and reads its output for that turn. The daemon passes the known
conversation ID so the agent can resume it, and uses the ID reported at startup for later turns. The
daemon waits for the turn's files to reach the execution host before launching the process. If a
stop arrives during setup, keep the run held until the pending setup finishes and skip process
launch for the closed turn.

A headless turn ends once, when its process exits, with the last end the adapter reported. An agent
can write a result and keep running, such as while a background shell or subagent runs. When that
task wakes the agent, it writes more output and a new result before it exits. Each later end
replaces the one before it, and the output and readings after a first end reach the session as
before it. For a turn whose process writes several results, the adapter counts the usage of each
model call once, across a conversation reset. A later result with zeroed counters keeps the usage
that earlier results reported. If the stream has no end, the reader can infer one from the output.
If the reader cannot infer an end, the daemon records `no_result` for an exit code of zero and
`process_lost` for any other exit result. If launch fails, the daemon settles the turn and lets the
queue advance. It records `host_unavailable` when the turn's host or its credential broker could not
take the launch, so a caller knows that no agent ran. For any other launch failure, it records
`agent_error`. Result text and reported usage belong to the turn. Conversation totals carry into a
resumed turn and survive a run that reports no totals, unless the reader reports that the
conversation restarted or that the process moved to another agent session.

When `session.kill` stops a headless session, its state becomes `exited` and the daemon settles the
running turn with the newest reported end if there is one, or with `stopped`. If a run is held, the
daemon settles queued turns as `stopped`. Keep the run held while the provider's exit result is
pending, so a later submit waits in the queue.

A headless session's `lifecycle.harness` reads `running`, and its `alive` reads true, only while a
run is held, because only then can an agent process run. A killed session's state is `exited` at
once, but its harness reads `running` until the stopped turn's process exits. Between turns the
harness reads `exited` and `alive` reads false, while the session's state stays what the last turn
left, and the session takes prompts until its state is `exited`. A client that asks whether a
session takes prompts reads `isSessionOpen` in `@atc/protocol`, not `alive`. When the provider loses
a turn's process instead of seeing it exit, the harness reads `exited` with `endConfirmed` false,
because the process may still run on the host.

On a target whose hosts can sleep, a turn's host setup sets `lifecycle.vm` to `awake`. When a turn's
process exits, the daemon puts the host to sleep and sets `lifecycle.vm` to `asleep` for every
session on it, once no terminal, readying or turn, running or queued, is on that host. A sub-session
shares its parent's host, so a turn of either keeps it awake. The sleep waits a microtask after the
turn ends, so the session's next queued turn starts first and keeps the host awake. When the
provider loses a turn's process instead of seeing it exit, the host stays awake after that turn and
every later one, because the process may still run.

`session.kill` with `stopOnly` on the session that owns the host sleeps the host at once when the
session is idle, and after the stopped turn's process exits when a turn runs. This stop also sleeps
a host where a process was lost. A stop of a sub-session on its parent's host sleeps that host only
as a turn's end would. The imp provider ends a turn's process that ignores SIGTERM with SIGKILL
after a grace period, so such a process cannot keep the host's lease.

While a host holds a headless session, the daemon asks the provider for the host's state on the
daemon's clock, a set interval after the last read settled, and only when no terminal or turn runs
there. A restored terminal session lists in headless mode until its terminal comes back, but only a
session kept headless counts. The provider answers without waking the host, so a host that slept
between turns reads `asleep`.

A read that fails reads `unknown`, and the first failure in a row is logged. A read that runs out of
time, or that is under way when the daemon stops, is aborted, and the provider ends it at once; the
daemon disposes of its providers only after that. The other headless sessions on a host that a
terminal or a turn keeps busy read `awake`. A read changes nothing for a session that started a
turn, opened a terminal or changed its host state while the read was out.

## Mode handoffs

To switch modes, the daemon requires an agent session ID and checks whether the conversation can
resume. For local sessions, it uses the adapter to check. For remote sessions, the daemon uses the
captured ID as evidence because the transcript lives on the execution host. If the check fails, the
daemon returns `session_dead`. See [transcripts](transcripts.md).

`session.eject` requires a terminal handle, headless support, the target's kill and headless
capabilities, and usable plugin folders. Each refusal comes before the kill, so a refused eject
leaves the terminal running. The daemon clears the terminal handle and switches mode before killing
the terminal, so a late exit callback cannot mark the headless session exited. The daemon settles
the running terminal turn as `stopped`.

The handoff prompt takes its place in the headless queue at once, behind any turn queued at the
terminal before the eject. The daemon stores it as a queued turn and answers with its number once
stored, without waiting for the terminal's process to exit. An exit guard holds every queued turn
back until that process exits and the handoff turn's write settles, because resuming the
conversation while the old process still runs corrupts the handoff. An adopt waits for the same
guard. Until then no turn starts, so a prompt submitted during the wait queues behind the handoff
prompt. A session-end report doesn't release the guard, since the agent sends it before its process
exits. A daemon restart during the wait ends the stored handoff turn `process_lost`, as it ends
every open turn.

- When the process hasn't exited after the exit wait, the daemon force-kills it and waits again.
- When it still hasn't exited, the daemon ends the handoff turn and every other queued turn as
  failed with `process_lost`, and sets the session to `error` with a message that the handoff failed
  because the old process didn't exit. A prompt submitted later queues and starts only once that
  process exits.
- When the store can't write the handoff prompt, the eject fails with the store's error after the
  kill. Once the process has exited, the daemon ends every queued turn as failed and sets the
  session to `error` with that reason, unless a stop or an adopt took the handoff back first.
- A stop during the wait ends every queued turn as `stopped`. A removal ends them and stores nothing
  more.
- A prompt submitted after a stop still waits for the old process to exit. When the forced kill
  fails, the prompts queued by then end as failed, and later ones wait for the exit.

`session.adopt` of a session whose eject still waits ends the handoff prompt as `stopped`, then
waits for the old terminal's process to exit. While that process outlives its forced kill, each
adopt fails with `target_unavailable`, so no terminal resumes the conversation beside it. Once the
process exits or is stopped on its host, the next adopt goes ahead. `session.adopt` checks terminal
support, target auth policy and plugin folders before stopping the headless run. When adoption
initiates the stop, the daemon also settles prompts that arrive while the daemon still holds the
stopped run, so the prompts cannot start when the daemon releases the run. If a stop is in progress,
the daemon waits for it and keeps its original queue policy. Terminal setup can still fail after the
stop, including if access changes while setup is pending. If launch succeeds, the agent resumes the
conversation in a terminal under the same atc session ID.

## Stored ends

Use the stored turn to read an outcome. `session.get` reads a requested number or the highest stored
number, which can be a queued turn while an earlier one runs. The store commits the end with its
`turn.ended` event and any updated conversation totals, so a repeated end cannot replace the outcome
or add another event. For headless ends, the daemon submits this write before the resulting fleet
update. If the write fails, the daemon logs the failure and the live session status can move ahead
of the stored end.

When the daemon abandons a headless run for shutdown, it leaves the unfinished turn to settle on
restore. When the daemon restores a session from its saved record, it closes unfinished turns as
`process_lost` and continues numbering above the highest stored turn. The daemon uses the stored
queue to settle turns without replaying their prompts. See [session recovery](recovery.md).

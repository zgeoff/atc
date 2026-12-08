# A durable agent kind on imps

- **Status:** draft

pi-durable is an agent harness that commits each step of a run to SQLite as it goes: each model
request, each tool call's intent and its result. A process that dies mid-run reopens the store and
carries on from the last commit. This design adds it to atc as a second headless harness, `pi`,
beside Claude Code. Its turns run inside an imp, on a SQLite file local to the imp. After each turn,
the daemon copies a snapshot of that file to its own machine. When the imp's machine is lost, the
daemon puts the last snapshot into a new imp, and the next turn carries on from it.

This design builds on [headless sessions](./headless-sessions.md), which it needs in full: the `pi`
harness is headless only, and it runs only through the runner process. Once the owner approves it,
build each part below from it. The first trial runs a triage step on `pi` beside the same step on
Claude Code, and compares their outcomes, usage and failures.

```mermaid
flowchart LR
  daemon[daemon] -->|"startProcess: atc headless-run, harness pi"| runner[runner in the imp]
  runner -->|"Harness on SQLite"| store[(store in the imp)]
  runner -->|"end"| daemon
  daemon -->|"startProcess: atc durable-snapshot"| store
  daemon -->|"snapshot"| copy[(copy on the daemon's machine)]
  copy -->|"transferArchive on a new imp"| store
```

## Parts

| Order | Part                                                                       |
| ----- | -------------------------------------------------------------------------- |
| 1     | the `pi` harness: an adapter with a headless runner and no terminal form   |
| 2     | the snapshot after each turn, and its copy in the daemon's state directory |
| 3     | restore onto a new imp from the copy                                       |

Part 1 ships alone, with the store lost when its imp goes. Parts 2 and 3 ship together.

## Contracts

### The agent entry

```jsonc
// atc config, agents. …existing entries
"pi": {
  "harness": "pi",
  "model": "claude-opus-5-5",
  "credential": "anthropic-subscription" // an impz secret, reached through a placeholder variable
}
```

- An agent entry with `harness: "pi"` takes only `mode: 'headless'` spawns, on a target whose
  provider has `startProcess`.
- The model credential reaches the guest only as an impz placeholder variable, which the broker
  swaps for the real value on the provider's host. The guest never holds it.
- For a subscription credential, the runner sets `ANTHROPIC_OAUTH_TOKEN` to a dummy value shaped as
  a subscription OAuth token, with its `oat` prefix, so pi-ai sends it on its OAuth path, and the
  broker overwrites the bearer header. pi-ai sends any other token as an API key.

### The runner, for `pi`

`atc headless-run` with `harness: 'pi'` opens one pi-durable Harness per session on a SQLite file in
the session's guest folder, then runs the prompt as one run. It reads the same `RunnerRequest` and
prints the same `RunnerEvent` lines as for Claude Code.

```ts
// The runner, harness 'pi'. The guest path is fixed per session.
const store = `${sessionFolder}/pi/store.sqlite`;
// started: agentSessionID is the pi conversation's id
// end: result is the run's final text; output is the run's structured result when outputSchema
// is set; usage is pi.usage for this run, converted to TurnUsage
```

- `resume` names the pi conversation, and the next turn continues it.
- An interrupted run reopens on the next turn: pi-durable reruns a tool call declared
  `replay: "safe"` and gives the model an `interrupted` error for any other.
- `outputSchema` is passed to the run as a terminating tool whose input the schema types; the runner
  takes that tool's input as `output`.

### The snapshot

```ts
// After a pi turn's end event, the daemon pulls a snapshot.
const process = provider.startProcess({
  host,
  argv: ['atc', 'durable-snapshot', store],
  cwd: sessionFolder,
  env: {},
  stdin: '',
});
// The subcommand runs VACUUM INTO a temporary file, then prints it, and exits 0.
// The daemon writes it to <state>/durable/<session>/store.sqlite, replacing the last copy
// only after the new one is complete.
```

### Restore onto a new imp

When a `pi` session's imp is gone, the next submit to the session makes a new imp as a spawn does,
writes the copy into the session's guest folder with `transferArchive`, and then starts the turn.

## Constraints

- One process writes a session's store at a time: the runner. pi-durable takes no lock, and a second
  process that opens a live store takes over the first one's running tool as interrupted. The runner
  holds a lock file beside the store for the whole turn, and the daemon starts a turn only after the
  session's last runner has exited. A runner that can't take the lock ends the turn `failed` with
  `agent_error`.
- A snapshot runs only between turns, never during one, and takes the same lock.
- The daemon keeps one copy per session, and replaces it only with a complete snapshot.
- A failed snapshot leaves the last copy in place, and the daemon logs the failure; the session goes
  on.
- A forget removes the session's copy.
- A restore uses the copy as it stands, which is the store as of the end of the last turn that
  snapshotted. The turn numbers and each turn's end stay with the daemon's session, so a restore
  changes neither, and a program reads each turn it started by its number.
- A `pi` session never needs a terminal: the daemon refuses `adopt` and a `pty` spawn for it, as
  [headless sessions](./headless-sessions.md#constraints) says for any adapter with no terminal
  form.

## Builder decides

- How the snapshot crosses the process's stdout, such as base64 lines, and its integrity check.
- The pi tools the runner registers, and which of them are `replay: "safe"`.
- The conversion from `pi.usage` to `TurnUsage`.
- Test layout.

## Decisions

- pi-durable runs behind atc's agent port, inside an imp. atc, not the program that spawns the
  session, owns its store.
- The first version has no store service and no store URL in the config: the store lives with the
  session, and a copy lives on the daemon's machine.
- The first trial is a triage step on `pi` beside Claude Code.

## Designer's calls and assumptions

- **A snapshot after each turn, not a live replica.** A turn is the unit a program retries, so a
  copy as of the last turn's end loses the turn that was running, which a program sees as
  `runner_lost` and runs again. A copy older than that, after a failed snapshot, is an accepted risk
  below. A live replica such as Litestream would cut that loss to about a second, but it needs a
  writable target the guest can reach and a credential for it. Litestream stays the next step when
  the trial shows turns long enough for the loss to matter.
- **The daemon pulls; the guest pushes nothing.** The pull needs no credential in the guest and no
  listener on the daemon's machine.
- **`VACUUM INTO` for the snapshot.** It gives a consistent copy of a WAL database in one statement,
  with no tool beyond SQLite.
- **The pi-durable facts here come from the
  [agent session facts spike](https://github.com/zgeoff/atc/tree/spike/agent-session-facts/docs/design/headless-sessions/spikes/agent-session-facts),**
  run against pi-durable 1.8.0 and a fake provider: it recovers a killed run on open, a
  `VACUUM INTO` copy opens and runs, and it takes no lock on its store.
- **Assumed: the Anthropic API accepts the subscription token on pi-ai's OAuth path, with the
  broker's bearer header in place of the dummy.** The spike showed pi-ai's side, with no live call.
  Check with one run from an imp before part 1 ships. When it fails, the `pi` entry takes an API key
  secret through the same placeholder path.

## Open questions

None.

## Accepted risks

- **A restore can repeat a tool call's outside effect.** The copy is as of the last turn's end, so a
  turn that was running when the machine was lost runs again from its start. A tool that pushed or
  posted during that turn can do it again. It reaches the owner of the outside system, who sees the
  repeat. The first trial runs triage, which has no outside effect, and a later step with effects
  must make its tools idempotent, as pi-durable's own docs ask of a replay-safe tool.
- **A failed snapshot leaves an older copy.** A restore after it loses more than one turn. It
  reaches the program, which sees the session's conversation miss the later turns and starts a new
  session. The daemon's log names each failed snapshot.

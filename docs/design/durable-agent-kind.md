# A durable agent kind on imps

- **Status:** draft

pi-durable is an agent harness that commits each step of a run to SQLite as it goes: each model
request, each tool call's intent and its result. A process that dies mid-run reopens the store and
carries on from the last commit. Add it to atc as the `pi` adapter, which has a headless capability
and no terminal one. pi-durable has no command line of its own, so ship a small host command in the
adapter's package that runs one turn and prints pi's events as JSON lines. Its turns run inside an
imp, on a SQLite file local to the imp. After each turn, the daemon copies a snapshot of that file
to its own machine. When the imp's machine is lost, the daemon puts the last snapshot into a new
imp, and the next turn carries on from it.

This design builds on [headless sessions](./headless-sessions.md), which it needs in full: the
headless capability, `startProcess` on the imp provider, and the turn rules. Once the owner approves
it, build each part below from it. For the first trial, run a triage step on `pi` beside the same
step on Claude Code, and compare their outcomes, usage and failures.

```mermaid
flowchart LR
  daemon[daemon] -->|"startProcess: pi-turn run"| host[pi host in the imp]
  host -->|"Harness on SQLite"| store[(store in the imp)]
  host -->|"JSON lines"| daemon
  daemon -->|"startProcess: pi-turn snapshot"| store
  daemon -->|"snapshot"| copy[(copy on the daemon's machine)]
  copy -->|"transferArchive on a new imp"| store
```

## Parts

| Order | Part                                                                       |
| ----- | -------------------------------------------------------------------------- |
| 1     | the `pi` adapter and its host command, `pi-turn run`                       |
| 2     | the snapshot after each turn, and its copy in the daemon's state directory |
| 3     | restore onto a new imp from the copy                                       |

Part 1 ships alone, with the store lost when its imp goes. Parts 2 and 3 ship together.

## Contracts

### The agent entry

```jsonc
// atc config. …existing fields
"authProfiles": {
  "claude": {
    "secret": "claude-setup-token",
    "host": "api.anthropic.com",
    "header": "authorization",
    "scheme": "bearer"
  }
},
"agents": {
  "pi": {
    "kind": "pi",
    "args": ["--model", "claude-opus-5-5"], // passed to the pi host
    "auth": {
      "profiles": ["claude"],
      "placeholderEnv": { "ANTHROPIC_OAUTH_TOKEN": "<a value with the subscription token prefix>" }
    }
  }
}
```

- `AgentKind` gains `'pi'`, and the `pi` adapter's default `bin` is the pi host.
- The `pi` adapter's `planSpawn` is null, so an entry with `kind: "pi"` takes only
  `mode: 'headless'` spawns, on a target whose provider has `startProcess`.
- The model credential reaches the guest only as the placeholder in `auth.placeholderEnv`, which the
  broker swaps for the real value on the profile's host. The guest never holds it.
- The `pi` adapter refuses an `ANTHROPIC_OAUTH_TOKEN` placeholder without the subscription token
  prefix, since pi-ai sends any other token as an API key, and only a value with that prefix takes
  pi-ai's OAuth path, whose bearer header the broker overwrites.

### The pi host

The `pi` adapter's `planTurn` gives `pi-turn run`, with the turn request as JSON on stdin. The host
opens one pi-durable Harness per session on a SQLite file in the session's guest folder, runs the
prompt as one run, and prints one JSON line per event. The adapter's turn reader reads those lines.

```ts
// @atc/harness-pi. The host's stdin, and the lines it prints.
const store = `${sessionFolder}/pi/store.sqlite`; // fixed per session
type PiTurnLine =
  | { readonly kind: 'started'; readonly conversation: string } // the agentSessionID
  | { readonly kind: 'output'; readonly text: string }
  | { readonly kind: 'end'; readonly end: TurnEnd }; // usage is pi.usage for this run
```

- The host exits 0 after it prints `end`, and non-zero only on a crash.
- `resume` is the pi conversation's id, and the next turn continues that conversation.
- An interrupted run reopens on the next turn: pi-durable reruns a tool call declared
  `replay: "safe"` and gives the model an `interrupted` error for any other.
- The host passes `outputSchema` to the run as a terminating tool whose input the schema types, and
  takes that tool's input as `output`.
- `skills` lists skill folders. The host loads each with `loadSkillsFromDir` from pi's coding agent
  package, and adds them to the run's system prompt with `formatSkillsForPrompt`.
- `tools` lists the pi tools the host registers; the host refuses a name it doesn't have with an
  `end` of `failed` and `agent_error`.

### The snapshot

```ts
// After a pi turn ends, the daemon pulls a snapshot.
const process = provider.startProcess({
  host,
  bin: 'pi-turn',
  args: ['snapshot', store],
  cwd: sessionFolder,
  env: {},
  stdin: '',
});
// The host runs VACUUM INTO a temporary file, then prints it, and exits 0.
// The daemon writes it to <state>/durable/<session>/store.sqlite, replacing the last copy
// only after the new one is complete.
```

### Restore onto a new imp

When a `pi` session's imp is gone, the next submit to the session makes a new imp as a spawn does,
writes the copy into the session's guest folder with `transferArchive`, and then starts the turn.

## Constraints

- One process writes a session's store at a time. pi-durable takes no lock, and a second process
  that opens a live store takes over the first one's running tool as interrupted. `pi-turn` holds a
  lock file beside the store for the whole turn, and the daemon starts a turn only after the
  session's last process has exited. A host that can't take the lock ends the turn `failed` with
  `agent_error`.
- A snapshot runs only between turns, never during one, and takes the same lock.
- The daemon keeps one copy per session, and replaces it only with a complete snapshot.
- A failed snapshot leaves the last copy in place, and the daemon logs the failure; the session goes
  on.
- A forget removes the session's copy.
- A restore uses the copy as it stands, which is the store as of the end of the last turn that
  snapshotted. The turn numbers and each turn's end stay with the daemon's session, so a restore
  changes neither, and a program reads each turn it started by its number.

## Builder decides

- How the snapshot crosses the process's stdout, such as base64 lines, and its integrity check.
- The pi tools the host registers, and which of them are `replay: "safe"`.
- The conversion from `pi.usage` to `TurnUsage`.
- How the `pi` adapter maps `permissionMode`, and which modes it refuses.
- Test layout.

## Decisions

- pi-durable runs behind atc's agent port, inside an imp. atc, not the program that spawns the
  session, owns its store.
- The first version has no store service and no store URL in the config: the store lives with the
  session, and a copy lives on the daemon's machine.
- The first trial is a triage step on `pi` beside Claude Code.

## Designer's calls and assumptions

- **The host ships in the `pi` adapter's package, and the guest atc's install carries it.** The host
  is pi's own command line, so it lives with the adapter that reads its lines, and the imp
  provider's install puts it in the guest with no new artefact. Before part 1, check that the guest
  install can carry an adapter's command; when it can't, have the imp provider install the host
  beside the guest atc.
- **The host loads skills with pi's coding agent's loader.** pi-durable 1.8.0 loads no skills, and
  `@earendil-works/pi-coding-agent` 1.8.0 exports `loadSkillsFromDir` and `formatSkillsForPrompt`
  for the same `SKILL.md` folders: checked in both published packages.
- **A snapshot after each turn, not a live replica.** A copy as of the last turn's end loses the
  turn that was running. A program sees that turn end `process_lost`, and runs it again, since a
  turn is the unit a program retries. A copy older than that, after a failed snapshot, is an
  accepted risk below. A live replica such as Litestream would cut that loss to about a second, but
  it needs a writable target the guest can reach and a credential for it. Litestream stays the next
  step when the trial shows turns long enough for the loss to matter.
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
  repeat. The first trial runs triage, which has no outside effect. Make the tools of any later step
  with effects idempotent, as pi-durable's own docs ask of a replay-safe tool.
- **A failed snapshot leaves an older copy.** A restore after it loses more than one turn. It
  reaches the program, which sees the session's conversation miss the later turns and starts a new
  session. The daemon's log names each failed snapshot.

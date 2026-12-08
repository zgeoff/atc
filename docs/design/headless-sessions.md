# Headless sessions a program can run

- **Status:** draft

A program that hands work to an agent, such as a job queue, needs a session it can start with a
prompt, follow to a typed result, and stop. Today a headless session exists only by ejecting a live
terminal session, and only on the daemon's own host. The fleet contract can't start one. Its turn
can stay `working` forever, and its result is a string with no usage. This design makes headless a
spawn mode of the fleet contract. Each turn runs in a runner process that any execution target can
start, imps included, and ends with a typed outcome and its usage. The design also gives a session
on an imp a GitHub App token for one repo, through the imp broker, which is what lets imp sessions
skip permission prompts.

[A durable agent kind](./durable-agent-kind.md) builds on this design. Once the owner approves it,
build each part below from it. Read [sessions](../architecture/daemon/sessions.md#headless-handoff)
for today's headless handoff, which this design changes, and
[decision 0004](../decisions/0004-programs-reach-the-gateway-through-a-typed-api.md) for why a
program calls the fleet contract and not the MCP tools.

```mermaid
flowchart LR
  program[program] -->|"session.spawn mode headless"| gateway[gateway]
  gateway --> daemon[daemon]
  daemon -->|"startProcess"| provider[execution provider]
  provider --> runner["runner: atc headless-run"]
  runner -->|"one JSON event per line"| daemon
  daemon -->|"turn.ended event, session.get"| program
```

## Parts

| Order | Part                                                                                  |
| ----- | ------------------------------------------------------------------------------------- |
| 1     | the turn rules: one end per turn, an end on a stream with no result, usage in the end |
| 2     | headless spawn, the turn answer and the `turn.ended` event in the fleet contract      |
| 3     | the runner process, `atc headless-run`, started through the provider's `startProcess` |
| 4     | `startProcess` on the imp provider, which turns on `headless` for imp targets         |
| 5     | a GitHub App grant per imp session, and skip-permissions on imp targets that hold one |

Each part ships alone. Parts 1 and 2 work on the local target with today's in-process runner. Part 3
moves the runner out of the daemon process on every target.

## Contracts

### Headless spawn

A program spawns a headless session the way it spawns a terminal one, with `mode: 'headless'`. The
first turn starts as soon as the session exists, with `prompt` as its input.

```ts
const { session } = await fleet.session.spawn({
  daemon: 'build-host',
  agent: 'claude',
  cwd: '/work/widgets',
  target: 'imp',
  mode: 'headless',
  prompt: 'Fix the failing parser test, then reply with the outcome.',
  outputSchema: { type: 'object', properties: { fixed: { type: 'boolean' } }, required: ['fixed'] },
  tools: ['Read', 'Edit', 'Bash'],
  pluginDirs: ['/work/skills/verify'],
  idempotencyKey: 'attempt-01HZX4',
});
// → { session: { id: 's_7f2c', mode: 'headless', state: 'working', … }, turn: 1 }

// @atcx/contract, the daemon's and the fleet's session.spawn params. …existing fields, among
// them `pluginDirs`, which a headless spawn honours as a terminal spawn does
readonly mode?: 'pty' | 'headless'; // default 'pty'; a FEATURE_INPUT_FIELDS entry
readonly outputSchema?: JsonSchema; // headless only; the turn's outcome must match it
readonly tools?: readonly string[]; // any mode; the agent's whole built-in tool inventory

// @atcx/contract, the session.spawn and session.submit answers. …existing fields
readonly turn?: number; // the turn the call started, when the adapter reports turns
```

- The daemon refuses `mode: 'headless'` with `unsupported_operation` when the agent's adapter has no
  headless runner or the target lacks the `headless` capability. The error's `problem` names which.
- The daemon refuses `outputSchema` on a `pty` spawn with `invalid_params`. Only a headless turn
  ends in a result a schema can check: Claude's `--json-schema` works only with `--print`, and
  Codex's `--output-schema` only on `exec`.
- Each adapter maps `tools` to its harness, such as Claude's `--tools`. An adapter whose harness has
  no tool inventory, such as Codex, refuses a spawn that sets `tools`, with `unsupported_operation`.
- Turns come from the adapter, not the mode. An adapter that reports where a turn starts and ends,
  such as Claude through its hooks, numbers the turns of its sessions in either mode, and spawn and
  submit answer with `turn`. A terminal turn has a number and a state; only a headless turn has an
  `end` with a result, output and usage. Someone typing into a terminal session starts a turn atc
  didn't submit, so a submit's turn can queue behind it.
- A headless spawn needs a non-empty `prompt`.
- An idempotency key works for a headless spawn as for any spawn: a resend returns the same session
  and starts no second turn.

### A turn and its end

A turn is one prompt run to its end. `session.submit` on a headless session starts the next turn,
resuming the same agent session, and answers with that turn's number. A submit during a turn queues
its own turn: the daemon runs queued turns in order, one at a time, and each has its own number, end
and usage. The daemon never merges two prompts into one turn.

```ts
// `turn` defaults to the latest
const answer = await fleet.session.get({ session: 's_7f2c', turn: 1 });
// → { session: { …, state: 'done' }, …existing fields,
//     turn: { number: 1, state: 'ended', end: { kind: 'result', result: 'Fixed it.',
//       output: { fixed: true }, usage: { inputTokens: 18_220, outputTokens: 2_410,
//       cacheReadTokens: 120_000, cacheWriteTokens: 9_000, costUsd: 0.42, turns: 14,
//       durationMs: 91_000, models: { 'claude-opus-5-5': { … } } } } } }

// @atcx/contract, sessions. Shared by the get answer and the turn.ended event.
type TurnState = 'running' | 'queued' | 'ended';
interface Turn {
  readonly number: number; // 1 for the spawn's prompt, then +1 per submit
  readonly state: TurnState;
  readonly end: TurnEnd | null; // null until state is 'ended'
}
type TurnEnd =
  | {
      readonly kind: 'result';
      readonly result: string;
      readonly output: unknown | null;
      readonly usage: TurnUsage;
    }
  | {
      readonly kind: 'failed';
      readonly reason: TurnFailure;
      readonly detail: string;
      readonly usage: TurnUsage | null;
    };
type TurnFailure =
  | 'agent_error' // the agent's own error result, such as max turns or a structured-output retry
  | 'no_result' // the stream ended with no result message
  | 'stopped' // a kill or a stop ended the turn
  | 'runner_lost'; // the runner process died, or the daemon restarted under it
interface TurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: number | null; // null when the agent reports none
  readonly turns: number; // the agent's own model turns inside this turn
  readonly durationMs: number;
  readonly models: Readonly<Record<string, TurnUsage>>; // per model, as the agent reports it
}
```

The `get` params gain an optional `turn`, and the answer gains `turn: Turn | null`: the turn asked
for, or the latest, and null on a `pty` session. The event trail gains one event:

```ts
// @atcx/contract, daemon events. …existing kinds
{ kind: 'turn.ended', session: SessionID, turn: number, end: TurnEnd }
```

### The runner

`atc headless-run` is a subcommand of the atc binary, which the guest atc already carries on an imp.
It reads one request as JSON on stdin, runs one turn through the agent's harness, and writes one
JSON event per line on stdout. It exits 0 after it writes `end`, and non-zero only on a crash.

```ts
// plugin-api. The request the daemon writes, and the events the runner prints.
interface RunnerRequest {
  readonly harness: string; // 'claude'; the durable kind adds 'pi'
  readonly cwd: string;
  readonly prompt: string;
  readonly resume?: AgentSessionID;
  readonly priorTotals?: TurnUsage; // the session's previous result's totals, subtracted on resume
  readonly outputSchema?: JsonSchema;
  readonly tools?: readonly string[];
  readonly pluginDirs: readonly string[]; // the agent entry's and the spawn's
  readonly model?: string;
  readonly effort?: string;
  readonly permissionMode: 'default' | 'skip'; // 'skip' only on a target that allows it, part 5
}
type RunnerEvent =
  | { readonly kind: 'started'; readonly agentSessionID: AgentSessionID }
  | { readonly kind: 'output'; readonly text: string } // rendered for the screen and the trail
  | { readonly kind: 'end'; readonly end: TurnEnd };

// plugin-api, ExecutionProvider. …existing fields
// A plain process, no PTY. Present on a provider whose capabilities include `headless`.
readonly startProcess?: (spec: ProcessSpec) => ProcessHandle;
interface ProcessSpec {
  readonly host: string;
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>; // built as a harness's environment is
  readonly stdin: string; // written whole, then closed
}
interface ProcessHandle {
  readonly onLine: (listener: (line: string) => void) => void; // stdout, split on newlines
  readonly kill: () => void;
  readonly exited: Promise<{ readonly exitCode: number | null }>;
}
```

The local provider implements `startProcess` with a child process, and the imp provider through its
exec channel to the guest. The adapter's `headlessRunner` becomes a function that builds the
`RunnerRequest`; the daemon starts the process and reads the events, the same way on every target.

### A GitHub App token per imp session

The imp broker holds a GitHub App's private key as a `github-app` secret and mints installation
tokens itself. A guest never holds the token: the broker sets it on requests to the hosts of the
`github` preset. A grant can be narrowed to methods and paths.

When an imp target names a GitHub App secret, the imp provider grants it to each session's imp with
a filter narrowed to the session's repo, and removes the grant when the imp goes. Today's
`createGrant` in the imp client sends no filter, so part 5 adds the filter to that call:

```jsonc
// atc config, an imp target. …existing fields
"githubApp": {
  "secret": "fleet-app", // the github-app secret's name in impd
  "skipPermissions": true // allow permissionMode 'skip' on this target
}
```

- The provider grants the secret only for the session's own repo, with these paths and no `methods`,
  since git needs GET and POST and the REST API needs PATCH and DELETE too:
  `/repos/<owner>/<repo>/**`, `/<owner>/<repo>.git/**`, `/<owner>/<repo>/info/refs`,
  `/<owner>/<repo>/git-upload-pack` and `/<owner>/<repo>/git-receive-pack`. The owner and repo are
  written exactly as the session's remote URL writes them. One filter covers every host of the
  `github` preset.
- The grant refuses `/graphql`, so `gh pr` and `gh issue` fail with 403 in a session; `gh api` on
  REST paths and git work.
- A session whose workspace has no GitHub repo gets no grant.
- The provider never grants the secret without the repo filter.
- With `skipPermissions` set, the target allows `permissionMode: 'skip'` for headless turns and the
  skip flag for terminal spawns, only for a session that holds its repo-scoped grant. The daemon
  refuses both with `unsupported_operation` when `skipPermissions` is unset or the session holds no
  grant, a session with no GitHub repo among them.

### What a job queue calls

A job queue that runs one attempt as one headless turn needs five calls, all on the fleet contract.
boxxy's worker port is the case this design is built for:

| The queue's call              | The fleet call                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------ |
| start an attempt              | `session.spawn` with `mode: 'headless'` and the attempt id as `idempotencyKey` |
| continue an earlier attempt   | `session.submit` to that attempt's session, under the new attempt's key        |
| read an attempt               | `session.get` with the attempt's turn, or that turn's `turn.ended` event       |
| stop an attempt, keeping work | `session.kill` with stop-only, so the session stays listed                     |
| forget an attempt             | `session.forget`                                                               |

- The queue keeps the turn number the spawn or the submit answered, so each attempt reads its own
  turn, also after a later submit or a restore.
- A `turn.ended` with `kind: 'result'` is the attempt's outcome: `output` parsed by the step's
  schema, and `usage` as the attempt's own totals, since one turn is one attempt.
- A session the daemon no longer lists reads as gone.
- `session.submit` takes an `idempotencyKey`, so a resent continue starts one turn. This is a new
  optional input field.

## Constraints

- A turn ends once. The first `end` event, or the runner's exit without one, ends it; the daemon
  records any later event in its log and changes nothing.
- A turn the daemon killed, for a stop or a kill, ends `failed` with `stopped`. Any other runner
  exit without an `end` ends the turn `failed` with `no_result` when it exited 0, and `runner_lost`
  otherwise.
- A turn's `result` string keeps today's 16,384-byte cap for display. Its `output` is stored whole
  up to 1 MiB; a larger output ends the turn `failed` with `agent_error`.
- `usage` comes from the agent's own result message, and never from an estimate. The runner takes
  tokens from `modelUsage`, which counts subagents. On a resumed session, the SDK's `modelUsage` and
  `total_cost_usd` cover every earlier query, an aborted one included, so the turn's `usage` is the
  result's totals less the totals of the session's previous result, which the daemon keeps with the
  session and passes in the runner request.
- A result with subtype `success` and `is_error: true` ends the turn `failed` with `agent_error`.
- The runner always passes `tools` to the SDK; the SDK's default inventory is wide.
- The daemon refuses an `outputSchema` that is not a JSON Schema draft-07 object, with
  `invalid_params`. The CLI exits before any result on draft 2020-12 or a top-level union.
- A daemon restart ends a running turn `runner_lost`. Restore brings a headless session back as
  headless, with no terminal, and starts no turn; the next submit resumes the agent session.
- The fleet row records the session's `mode`, so restore can tell a headless session from a terminal
  one.
- A headless session never needs `planSpawn`. An adapter with a headless runner and no terminal form
  is valid; the daemon refuses `adopt` and a `pty` spawn for it.
- A grant the provider makes for a session is removed when the session's imp is destroyed, and a
  grant left by a crash is removed at the next start of that imp.
- The daemon keeps each turn's end with the session, and `session.get` answers the turn it names, or
  the latest.
- `bun run check:contract-compat` passes: every new input field is optional, and every new answer
  field is added.

## Builder decides

- How the runner renders SDK messages into `output` lines.
- The names of internal helpers, and how the daemon parses runner lines.
- The `JsonSchema` type's source, as long as the contract package keeps no new dependency.
- Test layout, and whether the stub headless runner becomes a stub runner process.

## Decisions

- Programs reach headless sessions through the fleet contract, which `@atcx/client/gateway` serves
  ([decision 0004](../decisions/0004-programs-reach-the-gateway-through-a-typed-api.md)).
- The order is the typed contract first, then headless, then headless on imps, then the
  [durable agent kind](./durable-agent-kind.md).
- An imp session gets its GitHub access from a GitHub App through the imp broker. An imp target may
  skip permission prompts only when each session's grant is scoped to its own repo.

## Designer's calls and assumptions

- **The runner is a process, on every target.** One path for local and remote keeps the daemon free
  of agent SDKs, and an imp can run a turn only in the guest. The in-process runner goes once part 3
  ships.
- **The runner reuses the guest atc binary.** The imp provider already installs it, so no new
  artefact ships to the guest.
- **A submit during a turn queues; it no longer answers `busy`.** A program can't tell when an
  unattended turn will end, so a refusal would make every caller poll.
- **The SDK and broker facts here come from the
  [agent session facts spike](https://github.com/zgeoff/atc/tree/spike/agent-session-facts/docs/design/headless-sessions/spikes/agent-session-facts),**
  run against the installed SDK and broker code and a fake provider, with no live model or GitHub
  App. The result carries every field the turn end names; an aborted query yields no result and
  resumes; an error result is followed by a throw. Before part 1, the builder runs one live session
  with one resume and checks the usage subtraction. Before part 5, the builder clones and pushes
  from an imp through the filtered grant. When git paths can't be narrowed, the target gets no grant
  and the daemon refuses `skipPermissions` until they can.

## Open questions

- **For the owner: how a session's agent reaches pull requests and issues.** `gh pr` and `gh issue`
  call `/graphql`, which names the repo in the request body, so no path filter can scope it. The
  options are agents on git and `gh api` REST paths only; a grant that adds `/graphql`, which then
  reaches every repo the installation covers and weakens the case for `skipPermissions`; or one App
  installation per repo, so the token itself covers one repo. Until it is settled, the grant refuses
  `/graphql`.

## Accepted risks

- **A daemon restart loses the turn that was running.** It reaches the program that spawned the
  session, which sees `runner_lost` in the `turn.ended` event and submits again or starts a new
  session. The agent session resumes, so the work done so far is kept.
- **A stopped turn's tokens count on the session's next turn.** An aborted query yields no result,
  so its usage first shows in the next result's totals. It reaches the program as one turn that
  looks costlier than it was, right after a `stopped` end it can see.
- **A turn that pushed before a restart can push again on its retry.** It reaches the repo's owner,
  who sees a second push to the same branch. A push of the same commit changes nothing, and the
  agent works from the pushed branch.

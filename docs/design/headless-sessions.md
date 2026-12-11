# Headless sessions a program can run

- **Status:** draft

A program that hands work to an agent, such as a job queue, needs a session it can start with a
prompt, follow to a typed result, and stop. Today a headless session exists only by ejecting a live
terminal session, and only on the daemon's own host. The fleet contract can't start one. Its turn
can stay `working` forever, and its result is a string with no usage.

This design makes headless a capability of a harness adapter, beside the terminal one it has today.
The headless capability returns the command that runs one turn, and a reader for that harness's own
output stream. The daemon starts the command through the execution provider, on any target, imps
included, and keeps each turn and its typed end. Each session's agent also gets its skills and a
typed permission mode, in either mode. A session on an imp gets a token for its own repo from
[a scoped GitHub App grant](../architecture/access/runtime-credentials.md#scoped-github-app-grants).

[A durable agent kind](./durable-agent-kind.md) builds on this design. Once the owner approves it,
build each part below from it. Read [mode handoffs](../architecture/sessions/turns.md#mode-handoffs)
for today's headless handoff, which this design changes, and
[decision 0004](../decisions/0004-programs-reach-the-gateway-through-a-typed-api.md) for why a
program calls the fleet contract and not the MCP tools.

```mermaid
flowchart LR
  program[program] -->|"session.spawn mode headless"| gateway[gateway]
  gateway --> daemon[daemon]
  daemon -->|"planTurn"| adapter[harness adapter]
  daemon -->|"startProcess"| provider[execution provider]
  provider --> harness["the harness's own command, such as claude -p"]
  harness -->|"its own JSON lines, read by the adapter"| daemon
  daemon -->|"turn.ended event, session.get"| program
```

## Parts

| Order | Part                                                                                   |
| ----- | -------------------------------------------------------------------------------------- |
| 1     | the turn rules: one end per turn, an end on a stream with no result, usage in the end  |
| 2     | headless spawn, the turn answer and the `turn.ended` event in the fleet contract       |
| 3     | the headless capability on the Claude, Codex and Grok adapters, run by `startProcess`  |
| 4     | `startProcess` on the imp provider, which turns on `headless` for imp targets          |
| 5     | `skills` and a typed `permissionMode` on the agent entry and the spawn, in either mode |

Each part merges alone, and the five release together in one atc major. Parts 1 and 2 work on the
local target with today's in-process runner. Part 3 replaces that runner on every target.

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
  skills: ['/work/skills/verify'],
  permissionMode: 'bypassPermissions',
  idempotencyKey: 'attempt-01HZX4',
});
// → { session: { id: 's_7f2c', mode: 'headless', state: 'working', … }, turn: 1 }

// @atcx/contract, the daemon's and the fleet's session.spawn params. …existing fields
readonly mode?: 'pty' | 'headless'; // default 'pty'; a FEATURE_INPUT_FIELDS entry
readonly outputSchema?: JsonSchema; // headless only; the turn's outcome must match it
readonly tools?: readonly string[]; // any mode; the whole built-in tool inventory, in the harness's names
readonly skills?: readonly string[]; // any mode; skill folders, each holding a SKILL.md
readonly permissionMode?: PermissionMode; // any mode; wins over the agent entry's

// @atcx/contract, the session.spawn and session.submit answers. …existing fields
readonly turn?: number; // the turn the call started, when the adapter reports turns
```

- The daemon refuses `mode: 'headless'` with `unsupported_operation` when the agent's adapter has no
  headless capability or the target lacks the `headless` capability. The error's `problem` names
  which.
- The daemon refuses `outputSchema` on a `pty` spawn with `bad_args`, atc's code for bad params.
  Only a headless turn ends in a result a schema can check: Claude's `--json-schema` works only with
  `--print`, and Codex's `--output-schema` only on `exec`.
- Each adapter maps `tools` to its harness, such as Claude's `--tools`. An adapter whose harness has
  no tool inventory, such as Codex, refuses a spawn that sets `tools`, with `unsupported_operation`.
  Tool names are the harness's own, such as Claude's `Bash` and Grok's `run_terminal_cmd`, and the
  agent list's `spawnOptions` lists each agent's names as the option's `values`.
- Turns come from the adapter, not the mode. An adapter that reports where a turn starts and ends,
  such as Claude through its hooks, numbers the turns of its sessions in either mode, and spawn and
  submit answer with `turn`. Someone typing into a terminal session starts a turn atc didn't submit,
  and that turn takes the next number, so a submit's turn can queue behind it.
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
  readonly number: number; // 1 for the spawn's prompt, then +1 per turn, submitted or typed
  readonly state: TurnState;
  readonly end: TurnEnd | null; // null until state is 'ended'
}
type TurnEnd =
  | { readonly kind: 'done' } // a terminal turn: the agent stopped and waits; no result or usage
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
  | 'usage_limit' // the account behind the model hit its usage limit
  | 'no_result' // the stream ended with no result
  | 'stopped' // a kill or a stop ended the turn
  | 'process_lost'; // the turn's process died, or the daemon restarted under it
interface TurnUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: number | null; // the harness's list price for the tokens, never a charge; null
  // when the harness reports none, as Codex never does
  readonly turns: number | null; // the agent's model rounds in this turn; null for Codex
  readonly durationMs: number; // the turn's process, start to exit, timed by the daemon
  readonly models: Readonly<Record<string, TurnUsage>>; // per model; empty for Codex, which gives none
}
```

The `get` params gain an optional `turn`, and the answer gains `turn: Turn | null`: the turn asked
for, or the latest, and null on a session whose adapter reports no turns. A headless turn ends
`result` or `failed`; a terminal turn ends `done` or `failed`. The event trail gains one event, for
turns in either mode:

```ts
// @atcx/contract, daemon events. …existing kinds
{ kind: 'turn.ended', session: SessionID, turn: number, end: TurnEnd }
```

### The headless capability

An adapter may have a terminal capability, `planSpawn`, which gives the command a PTY runs, and a
headless capability, which gives the command for one turn and reads that command's output. Both work
from the same agent entry, so a session's config, plugins, auth and transcript are the same in
either mode, and eject moves one agent session from a terminal to headless turns.

```ts
// The daemon, for each turn. The same on every target.
const request = { cwd, prompt, resume, outputSchema, tools, skills, permissionMode, priorTotals };
const plan = adapter.headless.planTurn(request);
// → { bin: 'claude', args: ['-p', '--output-format', 'stream-json', '--verbose',
//      '--resume', '0d6f…', '--json-schema', '{…}', '--tools', 'Read,Edit,Bash',
//      '--plugin-dir', '<scratch>/skills-plugin', '--permission-mode', 'bypassPermissions'],
//    env: { … }, stdin: 'Fix the failing…' }
const reader = adapter.headless.createTurnReader(request);
const process = provider.startProcess({ host, cwd, ...plan, env: { ...harnessEnv, ...plan.env } });
process.onLine((line) => {
  for (const reading of reader.readLine(line)) {
    // { kind: 'started', agentSessionID } → kept with the session for the next resume
    // { kind: 'output', text } → the screen and the trail
    // { kind: 'end', end } → the turn's end
  }
});

// plugin-api, AgentAdapter. …existing fields; `headlessRunner` and its request, events and
// handle types go
readonly planSpawn: ((opts: SpawnOptions, session?: SessionID) => SpawnPlan) | null; // null: no terminal
readonly headless: HeadlessCapability | null; // null: no headless turns

interface HeadlessCapability {
  readonly planTurn: (request: TurnRequest) => TurnPlan; // pure
  readonly createTurnReader: (request: TurnRequest) => TurnReader;
}
interface TurnRequest {
  readonly cwd: string;
  readonly prompt: string;
  readonly resume?: AgentSessionID;
  readonly outputSchema?: JsonSchema;
  readonly tools?: readonly string[];
  readonly skills: readonly string[]; // the agent entry's and the spawn's
  readonly permissionMode?: PermissionMode; // the spawn's, else the agent entry's
  readonly model?: string; // the spawn's, else the agent entry's
  readonly effort?: string; // the spawn's, else the agent entry's
  readonly priorTotals?: TurnUsage; // the session's previous result's totals, for the subtraction
  // …the adapter's own spawn options, such as Claude's `pluginDirs`
}
interface TurnPlan {
  readonly bin: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>; // laid over the harness environment
  readonly stdin: string; // written whole, then closed
  readonly files: GuestSpawnPlan['files']; // such as the skills plugin folder or a schema file
  // no admission: the daemon makes it after it binds the host, as for a terminal spawn
}
interface TurnReader {
  // Pure over the lines so far. Returns nothing for a line that changes nothing.
  readonly readLine: (line: string) => readonly TurnReading[];
}
type TurnReading =
  | { readonly kind: 'started'; readonly agentSessionID: AgentSessionID }
  | { readonly kind: 'output'; readonly text: string }
  | { readonly kind: 'end'; readonly end: TurnEnd };

// plugin-api, ExecutionProvider. …existing fields
// A plain process, no PTY. Present on a provider whose capabilities include `headless`.
readonly startProcess?: (spec: ProcessSpec) => ProcessHandle;
interface ProcessSpec {
  readonly host: string;
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly withheldEnv: readonly string[]; // as spawnHarness takes it
  readonly stdin: string;
  // …and the broker fields `buildBrokerSpec` gives a terminal spawn, from the admission the daemon
  // makes for the turn's host, as `HarnessPlan['admission']`
}
interface ProcessHandle {
  readonly onLine: (listener: (line: string) => void) => void; // stdout, split on newlines
  readonly kill: () => void;
  readonly exited: Promise<{ readonly exitCode: number | null }>;
}
```

Each of the four harnesses fills the same request and the same turn end. The prompt goes on stdin
for all four.

| Request or stream field | Claude                                    | Codex                                       | Grok                                              | pi                              |
| ----------------------- | ----------------------------------------- | ------------------------------------------- | ------------------------------------------------- | ------------------------------- |
| one turn's command      | `claude -p --output-format stream-json`   | `codex exec --json -`                       | `grok -p --output-format streaming-messages-json` | the pi host                     |
| `resume`                | `--resume <id>`                           | `codex exec resume <id>`                    | `-r <id>`                                         | the conversation id             |
| `outputSchema`          | `--json-schema`                           | `--output-schema <file>`                    | `--json-schema`                                   | a terminating tool              |
| `tools`                 | `--tools`                                 | refused: no inventory flag                  | `--tools`                                         | the tools the host enables      |
| `skills`                | a generated plugin folder, `--plugin-dir` | a session `CODEX_HOME`                      | a session `GROK_HOME`                             | pi's skill loader               |
| `permissionMode`        | `--permission-mode`                       | `default` and `bypassPermissions` only      | `--permission-mode`, the same names               | the tools the host enables      |
| model                   | `--model`                                 | `-m`                                        | `-m`                                              | the host's model, `provider/id` |
| agent session id        | the first line's `session_id`             | `thread.started`'s `thread_id`              | the `init` line's `session_id`                    | the host's `started`            |
| the turn's one end      | the `result` line                         | `turn.completed` or `turn.failed`           | the `result` line                                 | the host's `end`                |
| result text             | `result`                                  | the last `agent_message` item               | `result`                                          | the run's last message          |
| structured output       | `structured_output`                       | the last agent message, parsed as JSON      | `structured_output`                               | the terminating tool's input    |
| tokens                  | `modelUsage`, summed over the session     | `turn.completed`'s `usage`, no cache writes | `modelUsage`, for this run                        | `pi.usage`'s change in the turn |
| cost                    | `total_cost_usd`, summed over the session | none                                        | `total_cost_usd`, 0 when unknown                  | pi-ai's catalog price           |
| model rounds            | `num_turns`                               | none                                        | `num_turns`                                       | the turn's assistant entries    |
| error kinds             | the result's subtype, and `is_error`      | `turn.failed`'s message                     | the result's subtype                              | the host's failed end           |

- Each adapter whose harness has a tool inventory always passes it, since every default inventory is
  wide.
- Claude's `--plugin-dir` also carries the entry's and the spawn's `pluginDirs`.
- Codex resumes through its `exec resume` subcommand, which takes no `--sandbox`, so the Codex
  adapter sets the sandbox on a resumed turn with `-c sandbox_mode=…`.
- The Codex adapter puts `outputSchema` in `plan.files`, and passes that file's path to
  `--output-schema`.
- The Grok reader reads a `total_cost_usd` of 0 as no cost, `null`, because Grok writes 0 for an
  unknown cost.
- An agent error ends the turn `failed` with `agent_error`, and `detail` carries the harness's
  subtype or message. An error that says the account hit its usage limit ends it `usage_limit`
  instead, so a program can tell the account's limit from the work's own failure. Before each reader
  is built, check how its harness reports a usage limit in its stream, and map only that.
- The daemon readies the target for a turn through the guest setup a terminal spawn uses: it
  prepares the host, runs the adapter's auth check, and writes `plan.files` into the session's guest
  folder. It installs atc in the guest when the adapter has `planGuestSpawn` or its turn command is
  atc's own, as pi's is.
- The daemon builds the harness environment for a turn as it does for a terminal spawn, the auth and
  the withheld variables included, lays `plan.env` over it, and makes the broker admission once it
  binds the host, so impd requires the broker for the turn's process as it does for a terminal
  harness.
- The local provider implements `startProcess` with a child process, and the imp provider through
  its exec channel to the guest.
- The daemon runs no agent loop: each turn's process runs it. When a harness's own command has no
  stream that carries a turn's end, its adapter's package ships a small host command, as the
  [durable agent kind](./durable-agent-kind.md#the-pi-host) does for pi.

### Skills and plugins

A skill is a folder holding a `SKILL.md`, in one format that Claude, Codex, Grok and pi all read. A
plugin is one harness's own extension bundle, such as a Claude plugin or a Codex plugin from a
marketplace. `skills` is a spawn option and an agent-entry field for every adapter; `pluginDirs`
stays the Claude adapter's own option, which the agent list marks unsupported for every other agent,
as it does now.

```jsonc
// atc config, an agent entry. …existing fields
"skills": ["~/skills/verify", "~/skills/code-style"]
```

- A session gets the agent entry's skills and the spawn's, in that order.
- The Claude adapter builds one plugin folder in the session's guest folder, through `plan.files` in
  headless mode and the guest spawn plan in a terminal, whose `skills` folder holds each skill
  folder, and passes it with `--plugin-dir`, in either mode. Claude has no flag that loads a skill
  folder, and a plugin folder with only a `skills` folder needs no manifest.
- The pi host loads each skill folder with pi's coding agent's skill loader, and puts them in the
  run's system prompt, as the [durable agent kind](./durable-agent-kind.md#the-tools) says.
- The Codex adapter gives each session that sets `skills` its own `CODEX_HOME`, in the session's
  guest folder. Its `skills` folder links the owner's skills and the session's, and its `auth.json`
  and `config.toml` link the owner's. The session keeps that home for life, so `codex exec resume`
  finds its thread there.
- The Grok adapter does the same with `GROK_HOME`, linking the owner's `auth.json` and
  `config.toml`. Grok's `--plugin-dir` exists only on `grok agent stdio`, not on `grok -p`.
- An adapter whose harness reads no skills refuses `skills` with `unsupported_operation`.
- The agent list's `spawnOptions` reports, for each agent, whether it takes `skills`, `tools`,
  `permissionMode` and `outputSchema`, as it does now for `pluginDirs`.

### The permission mode

```jsonc
// atc config, an agent entry. …existing fields
"permissionMode": "bypassPermissions"
```

```ts
// @atcx/contract. The spawn option above and the agent entry's field share it.
type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions';
```

- The spawn's `permissionMode` wins over the agent entry's. When neither sets one, the adapter reads
  the harness's own config as today, such as `--permission-mode` in the entry's args or Claude's
  settings `defaultMode`.
- Each adapter maps the mode to its harness, in either mode: Claude to `--permission-mode`, which
  replaces any `--permission-mode` in the entry's args; Grok to its `--permission-mode`, which takes
  the same six names; Codex `default` to no flag and `bypassPermissions` to
  `--dangerously-bypass-approvals-and-sandbox`.
- An adapter refuses a mode its harness can't honour, such as `plan` on Codex, with
  `unsupported_operation`. The error's `problem` names the mode and the harness. The daemon checks
  an agent entry's mode when it loads the config, and a spawn's when it spawns.
- The session's descriptor shows the mode the session runs under, as the screen's permission mode
  does today.

### The model and effort

```jsonc
// atc config, an agent entry. …existing fields
"model": "claude-opus-5-5",
"effort": "high"
```

- The fleet contract's `session.spawn` already takes `model` and `effort`. The agent entry gains the
  same two fields, as the defaults a spawn's values replace, so no entry passes a model in `args`.
- Each adapter maps both to its harness, in either mode: Claude `--model` and `--effort`, Codex `-m`
  and its reasoning effort, Grok `-m`, pi the host's model and thinking level. The value is the
  harness's own model name, such as `anthropic/claude-opus-5-5` for pi, which names the provider.
- An adapter refuses a value its harness can't honour with `unsupported_operation`, and the daemon
  checks an entry's values when it loads the config, as for `permissionMode`.
- The session's descriptor shows the model the session runs, as it does today for a spawn's model.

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
- `session.submit` takes an `idempotencyKey`, so a resent continue starts one turn. Its procedure
  meta sets `keyed: true`, so the gateway binds the key as it does a spawn's, and the daemon writes
  the turn's number, prompt and key in one store write before it answers; a resend with the same key
  answers that turn. Submit's params gain `replayOnly`, as spawn's and message's have: the gateway
  sets it on every send after the first, and a daemon that holds no submit under the key refuses it
  with `idempotency_key_unknown` and starts no turn, as the idempotency ledger does for the other
  keyed procedures.

## Constraints

- A turn ends once. The reader's first `end`, or the process's exit without one, ends it; the daemon
  records any later reading in its log and changes nothing.
- A turn the daemon killed, for a stop or a kill, ends `failed` with `stopped`. Any other exit
  without an `end` ends the turn `failed` with `no_result` when the process exited 0, and
  `process_lost` otherwise.
- A turn's `result` string keeps today's 16,384-byte cap for display. Its `output` is stored whole
  up to 1 MiB; a larger output ends the turn `failed` with `agent_error`.
- `usage` comes from the harness's own end, and never from an estimate, and covers only this turn.
  The Claude and Grok readers take tokens from `modelUsage`, which counts subagents. On a resumed
  session, Claude's `modelUsage` and `total_cost_usd` cover every earlier turn, an aborted one
  included, so the Claude reader subtracts `priorTotals`, the totals of the session's previous
  result, which the daemon keeps with the session. Grok's covers one run, which is one turn, and the
  pi host takes the change in `pi.usage` across the turn.
- A Claude result with subtype `success` and `is_error: true` ends the turn `failed` with
  `agent_error`.
- The daemon refuses an `outputSchema` that is not a JSON Schema draft-07 object, with `bad_args`.
  The CLI exits before any result on draft 2020-12 or a top-level union, so wrap a union of outcomes
  in one property of an object, and read `output` back through that property.
- A daemon restart ends every unfinished turn, running or queued, `process_lost`. Restore brings a
  headless session back as headless, with no terminal, and starts no turn; the next submit resumes
  the agent session.
- A stop or a kill ends the running turn and every queued turn `failed` with `stopped`. A forget
  drops the session's turns with it.
- The fleet row records the session's `mode` and its effective options (`model`, `effort`, `tools`,
  `skills`, `permissionMode` and `outputSchema`), so a restore brings the session back as it was and
  each turn runs under the options the spawn set.
- Every option applies the same on every target. The daemon never drops a flag from an entry's
  `args` because of the target, and refuses a headless turn only when the target's provider lacks
  what the adapter's headless capability needs: `startProcess` for every adapter, and `relay` too
  for `pi`. The build rewrites the two sentences of the
  [Claude subscription guide](../guides/configuration/claude-subscription.md) that say atc drops
  `--permission-mode` from an imp session's `args` and refuses a headless turn on every imp.
- An adapter with a headless capability and no `planSpawn` is valid; the daemon refuses `adopt` and
  a `pty` spawn for it. The agent list's `capabilities` gain `headless`, and `spawn` means a
  terminal spawn, so an adapter with no `planSpawn` reports `spawn: false` and the TUI's picker,
  which offers only agents with `spawn`, never offers it.
- The daemon allows eject on a session whose adapter has a headless capability, and the first
  headless turn resumes the terminal's agent session.
- The daemon keeps each turn's end with the session, and `session.get` answers the turn it names, or
  the latest.
- This design ships as one atc major version. The contract major goes up, so the build PR's title
  marks the change breaking for `check:contract-compat`. The daemon refuses a client on the old
  major, as it does today, so the daemon, the gateway, the TUI, the MCP server and every
  `@atcx/client` user, boxxy's worker among them, move to the new major together.

## Builder decides

- How each reader renders its harness's lines into `output` text.
- The names of internal helpers, and where in the daemon the turn loop lives.
- The `JsonSchema` type's source, as long as the contract package keeps no new dependency.
- Test layout, and whether the stub adapter's headless capability runs a stub command.

## Decisions

- Programs reach headless sessions through the fleet contract, which `@atcx/client/gateway` serves
  ([decision 0004](../decisions/0004-programs-reach-the-gateway-through-a-typed-api.md)).
- Build the typed contract first, then headless, then headless on imps, then the
  [durable agent kind](./durable-agent-kind.md).
- Headless is a capability of a harness adapter, beside its terminal capability. A harness with only
  headless turns, such as pi, is one more adapter.
- A harness's permission mode is set on the agent entry or the spawn, never on the target, and has
  no tie to GitHub access.

## Designer's calls and assumptions

- **One adapter per harness, with both capabilities; no `claude-headless` adapter.** Eject moves one
  agent session between the modes, and the two modes share the entry's config, plugins, auth and
  transcripts. A second adapter per harness would copy all four and make eject cross adapters.
- **The turn runs the harness's own command, and atc ships no runner of its own.** With one path for
  local and remote, the daemon carries no agent SDK, and the adapter that knows a harness reads its
  stream. The in-process SDK runner goes once part 3 ships.
- **Claude's turn runs on the CLI, not the Agent SDK.** The SDK spawns the same CLI with
  `--output-format stream-json`, passes `--json-schema`, `--resume`, `--tools` and `--plugin-dir`
  through as flags, and its result type is the CLI's `result` line, which the CLI writes once per
  turn: checked in Agent SDK 0.3.296 against Claude Code 2.1.339, with no model call. Before part 3,
  run one live turn with one resume, and check the result line's fields and the usage subtraction.
  When a field is missing, ship a small SDK host command in the Claude adapter's own package, as
  pi's does.
- **Claude, Codex and Grok ship a headless capability together, with pi.** Four harnesses test the
  turn end's shape: a field is nullable or empty only where a harness lacks it, as Codex lacks cost,
  model rounds and a split by model.
- **Codex's column comes from codex-cli 0.172.0's help and binary, with no model call.**
  `codex exec --json` writes `thread.started` with the thread id, `item.completed` with the agent's
  message, and `turn.completed` with token counts, or `turn.failed`; `codex exec resume` takes
  `--json` and `--output-schema`. Before building the Codex reader, run one live turn with one
  resume: check that the agent message parses against the schema, and whether `turn.completed`'s
  `usage` covers the turn or the whole thread. When it covers the thread, the Codex reader subtracts
  `priorTotals` as Claude's does.
- **Grok's turn uses `streaming-messages-json`, not `streaming-json`.** Only the Messages-shaped
  stream carries `structured_output`, and its `result` line matches Claude's, so the two readers
  share their parsing. Grok's column comes from grok 1.0.92's help and its headless mode guide, with
  no model call. Before building the Grok reader, run one live turn with one resume, and check
  `structured_output` and that `modelUsage` covers only the run.
- **A Codex session with skills gets its own `CODEX_HOME`.** Codex reads skills from
  `$CODEX_HOME/skills` and a repo's `.agents/skills` (codex-cli 0.172.0's binary names both).
  `CODEX_HOME` is set per process, so a home per session scopes skills without touching the shared
  folder or the repo. Check before building: a session home that links `auth.json` keeps the owner's
  login working, including a token refresh.
- **`PermissionMode` uses Claude's names.** Claude has the most modes, and the other harnesses map a
  subset or refuse.
- **A submit during a turn queues; it no longer answers `busy`.** A program can't tell when an
  unattended turn will end, so a refusal would make every caller poll.
- **The SDK facts here come from the
  [agent session facts spike](https://github.com/zgeoff/atc/tree/spike/agent-session-facts/docs/design/headless-sessions/spikes/agent-session-facts),**
  run against the installed SDK and a fake provider, with no live model. The result carries every
  field of the turn end; an aborted query yields no result and resumes; an error result is followed
  by a throw.

## Open questions

None.

## Accepted risks

- **A daemon restart loses the turn that was running.** It reaches the program that spawned the
  session, which sees `process_lost` in the `turn.ended` event and submits again or starts a new
  session. The agent session resumes, so the work done so far is kept.
- **A stopped turn's tokens count on the session's next turn.** An aborted query yields no result,
  so its usage first shows in the next result's totals. It reaches the program as one turn that
  looks costlier than it was, right after a `stopped` end it can see.
- **A Grok turn with an incomplete usage ledger reports zero tokens.** Grok writes 0 for each token
  count it can't account for. It reaches the program as a turn that cost nothing, which stands out
  in any spend report, and the session's transcript still holds the calls.
- **A turn that pushed before a restart can push again on its retry.** It reaches the repo's owner,
  who sees a second push to the same branch. A push of the same commit changes nothing, and the
  agent works from the pushed branch.

# Agent integration

The daemon runs an agent CLI using the launch plan from its adapter. The adapter also translates
that CLI's reports, so the daemon can apply the same session rules across agents. Hooks carry
conversation changes and turn details even when the terminal supplies its own status. The daemon
decides which reports can change the session, while the adapter interprets names from the agent's
own records.

```mermaid
flowchart LR
    D[Daemon] -->|Ask for a launch plan| A[Adapter]
    A -->|Command and instrumentation| D
    D -->|Launch on the session host| C[Agent CLI]
    C -->|Hook and statusline reports| R[Reporter intake]
    R -->|Interpret agent reports| A
    A -->|Session events and name sources| D
    C -->|Terminal status records| D
    D -->|Apply updates| S[Session state]
```

An adapter implements `AgentAdapter` for one configured agent entry. A name source tells the adapter
where to look for a title on the session host. A terminal status record is a state update that a
program writes into its terminal output.

See [turns](./turns.md) for how the daemon starts and settles a turn,
[message delivery](./message-delivery.md) for what the agent bridge delivers, and
[transcripts](./transcripts.md) for which conversation logs the daemon can read.

## Launch plans

Keep CLI flags, instrumentation, and report formats in the adapter. The app selects the adapter
implementation by the entry's kind, and the daemon registers the instance by ID. A Claude-compatible
backend is another configured entry, so a backend can use Claude Code's instrumentation while
reporting under its own ID. For spawn requests, the daemon checks advertised options and adapter
mode support, and checks target mode support for headless launches. For example, pi takes headless
turns, so a terminal spawn fails with `unsupported_operation` and the problem `agent_not_terminal`.

The adapter supplies the command, environment additions, and any files the guest needs. The daemon
prepares the guest before starting the command and passes `ATC_SESSION_ID` and `ATC_SOCKET` to the
execution provider. If an adapter supplies a guest planner and it declines the launch, refuse the
spawn. A local command could omit files or settings the guest needs. For launches that use remote
credentials, the daemon can also refuse project settings it cannot verify or that would override
sign-in. See [runtime credentials](../access/runtime-credentials.md).

## Instrumentation

Claude Code takes atc's generated settings and the `atc-bridge` mod on the command line, so atc can
add its reporters alongside configured hooks without installing hooks in the user's settings. Local
folder trust is a narrow exception to leaving the user's config alone. Under Claude Code's config
lock, atc trusts the scratch directory named in a local launch plan and can add opt-in trust for the
verified root of a local clone when the adapter supports it. The daemon refuses a launch if it
cannot set required scratch trust.

For ordinary Grok and Codex terminal hook reports, install the hooks printed by `atc grok-hooks` and
`atc codex-hooks`. A brokered Codex guest gets its hooks in the Codex home atc prepares for it. Keep
hook environments tied to their session. Codex normally launches without its shared background
server because that server runs hooks and tools in the environment of the terminal that started it.

## Hook reports

The reporter commands exit successfully even when delivery fails, so a broken report does not fail
the agent's hook. Claude Code's `statusLine` command reports when the session ID and socket are set,
then chains to a different statusline command from the user's settings if configured. The daemon
leaves these reports out of the durable hook trail. The daemon can hold a remote Claude Code start
report while the message bridge comes up, because Claude Code waits for its start hook before
beginning the first turn.

On the local reporter socket the daemon drops malformed hook lines. On a session bridge it refuses
stale bindings and reports for a different session. See
[request authority](../access/request-authority.md). A nested CLI can inherit the session
environment, so the daemon checks hook agent tags against the adapter's expected identity for
sessions with live runtime state. For compatibility it accepts untagged hooks until the runtime
receives a matching tagged report. The hook reporter also skips invocations that inherit
`CODEX_THREAD_ID` from a Codex tool.

The daemon keeps the adapter's hook state per live session so the adapter can interpret the next
report in context. Codex uses the thread ID from the latest start that names one to keep non-start
reports with a different thread ID from taking over. Grok keeps completions with mismatched prompt
IDs from ending the visible turn. A start can change the agent's conversation ID while the atc
session ID and terminal stay the same. Move the message bridge on a start so that a late completion
cannot move it back to an old conversation. A conversation end can leave the terminal alive, so let
process exit decide when the terminal is gone.

## Terminal status

The daemon reads `OSC 7501` status records directly from terminal output, so it can answer a status
query before a client sees it. A query leaves hook precedence alone. A valid report or clear
switches the terminal to status reporting. The root record has no parsed ID and can set the session
state. Child records appear separately. Keep invalid text out of parsed status records.

Once status reporting takes over, hooks still supply conversation identity, names, details, and
results. They also reach turn tracking for adapters that report terminal turns. When terminal status
controls the state, a clear, eviction, or reset that removes the root returns working or blocked to
idle and preserves done. Hook precedence stays the same when the root disappears. When a hook or
root record determines completion, the daemon shows idle with a client attached and done otherwise.

Before Claude Code reports its start, screen detection can keep a startup dialog visible as blocked
even while the CLI reports idle. On start the daemon stops checking the screen for startup dialogs
and reapplies the root status if present. A handoff to headless clears the terminal's status
authority. The daemon uses the headless runs for turn events, so late hooks from the terminal cannot
add headless turn events.

## Session names

Read a name from the session's execution host. The daemon skips a remote name refresh if the
session's target binding no longer allows command execution. Claude Code's custom title and Grok's
manual title can replace a name the user typed. The adapter skips automatic names if the session is
user-named when the refresh starts. Codex skips its index for a user-named session because the index
lacks title provenance.

When a refresh supplies a different, nonempty name, the daemon updates the live session and
announces the rename while attempting to persist the name to the fleet and session record. In an
accepted update, the daemon skips a nonempty rename for an agent-owned name and reports
`renameSkipped: agent_named`. Other allowed changes in the same request still apply.

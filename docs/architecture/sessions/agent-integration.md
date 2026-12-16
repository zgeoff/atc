# Agent integration

The daemon runs an agent CLI using the launch plan from its adapter. The adapter also translates
that CLI's reports, so the daemon can apply the same session rules across agents. Hooks carry
conversation changes and turn details even when the terminal supplies its own status. The daemon
checks which reports may update the session. The adapter interprets names in the agent's own
records.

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

An adapter implements `AgentAdapter` for one configured agent entry. The adapter uses the name
source to look for a title on the session host. A terminal status record is a state update that a
program writes into its terminal output.

See [turns](./turns.md) for how the daemon starts and settles a turn,
[message delivery](./message-delivery.md) for what the agent bridge delivers, and
[transcripts](./transcripts.md) for which conversation logs the daemon can read.

## Launch plans

Keep CLI flags, instrumentation, and report formats in the adapter. The app selects the adapter
implementation by the entry's kind, and the daemon registers the instance by ID. Give a
Claude-compatible backend its own config entry so it can use Claude Code's instrumentation and
report under its own ID. On a spawn request, the daemon checks the advertised options and whether
the adapter supports the requested mode. For a headless launch, the daemon also checks whether the
target supports headless mode. For example, pi takes headless turns, so a terminal spawn fails with
`unsupported_operation` and the problem `agent_not_terminal`.

The adapter supplies the command, environment additions, and any files the guest needs. The daemon
prepares the guest before starting the command and passes `ATC_SESSION_ID` and `ATC_SOCKET` to the
execution provider. If the adapter's guest planner declines the launch, refuse the spawn because a
local command could omit files or settings the guest needs. For launches that use remote
credentials, the daemon can also refuse project settings it cannot verify or that would override
sign-in. See [runtime credentials](../access/runtime-credentials.md).

## Instrumentation

Claude Code takes atc's generated settings and the `atc-bridge` mod on the command line, so atc can
add its reporters alongside configured hooks without installing hooks in the user's settings. For
Claude Code, atc edits the user's config only to set local folder trust. Under Claude Code's config
lock, atc trusts the scratch directory named in a local launch plan and can add opt-in trust for the
verified root of a local clone when the adapter supports it. The daemon refuses a launch if it
cannot set required scratch trust.

For ordinary Grok and Codex terminal hook reports, install the hooks printed by `atc grok-hooks` and
`atc codex-hooks`. For a brokered Codex guest, atc installs hooks in the Codex home it prepares.
Keep hook environments tied to their session. Codex normally launches without its shared background
server because that server runs hooks and tools in the environment of the terminal that started it.

## Hook reports

The reporter commands exit successfully even if delivery fails, so a delivery failure never fails
the agent's hook. Claude Code's `statusLine` command reports when the session ID and socket are set,
then runs the user's statusline command if the user configured a different one. The daemon omits
these reports from the saved hook history. The daemon can hold a remote Claude Code start report
while the message bridge comes up, because Claude Code waits for its start hook before beginning the
first turn.

The daemon drops malformed hook lines on the local reporter socket. On a session bridge it requires
a current binding and a report with the bound atc session ID. See
[request authority](../access/request-authority.md). A nested CLI can inherit the session
environment, so the daemon checks hook agent tags against the adapter's expected identity for
sessions with live runtime state. For compatibility, the daemon accepts untagged hooks until the
runtime receives a matching tagged report. The hook reporter also skips invocations that inherit
`CODEX_THREAD_ID` from a Codex tool.

The daemon keeps the adapter's hook state per live session so the adapter can interpret the next
report in context. The Codex adapter uses the thread ID from the latest start report that includes
one to keep reports with a different thread ID from taking over, unless they are start reports. It
reads a start report with the source `fork` and a null transcript path as a heartbeat, because an
ephemeral fork, such as a side chat, starts that way. The side chat's later reports carry its own
thread ID, so they read as heartbeats too. Grok keeps completions with mismatched prompt IDs from
ending the visible turn. A start report can change the agent's conversation ID while the atc session
ID and terminal stay the same. The daemon moves the message bridge only on starts, so a late
completion cannot move it back. The Codex bridge stays on its thread when a start report carries the
ID of an ephemeral thread, such as a side chat, because the App Server cannot resume one. Use
process exit to tell when the terminal is gone, because the terminal can stay open after a
conversation ends.

## Terminal status

The daemon reads `OSC 7501` status records directly from terminal output, so it can answer a status
query before a client sees the query. A query leaves hook precedence alone. A valid report or clear
switches the terminal to status reporting. The root record has no parsed ID and can set the session
state. Child records appear separately. Keep invalid text out of parsed status records.

After the terminal switches to status reporting, the daemon still uses hooks for conversation
identity, names, details, and results. For adapters that report terminal turns, the daemon also uses
hooks to track those turns. When terminal status controls the state and a clear, eviction, or reset
removes the root record, the daemon changes working or blocked to idle and keeps done. Hook
precedence stays the same when the root disappears. When a hook or root record determines
completion, the daemon shows idle with a client attached and done otherwise.

Before Claude Code reports its start, screen detection can keep a startup dialog visible as blocked
even while the CLI reports idle. On start the daemon stops checking the screen for startup dialogs
and reapplies the root status if present. When the session switches to headless, the daemon stops
using the terminal to set session status. The daemon uses the headless runs for turn events, so late
hooks from the terminal cannot add headless turn events.

## Session names

Read a name from the session's execution host. The daemon skips a remote name refresh if the
session's target binding bars command execution. If you have named the session when lookup starts,
the adapter skips automatic titles. In that case, the Codex adapter skips its index because the
index contains titles without their origin. Claude Code's custom title and Grok's manual title can
replace a name you entered.

The daemon applies a different, nonempty name even if you renamed the session during lookup. It
announces the rename and tries to save the name to the fleet and session record. If the daemon
accepts an update with a nonempty rename and the agent owns the name, the daemon skips the rename
and reports `renameSkipped: agent_named`. Other allowed changes in the same request still apply.

# Adapters

An adapter is everything atc knows about one agent CLI. The daemon's session core never sees past
the adapter interface, so a new agent CLI needs only a new adapter. Each adapter plans how its agent
starts on a local or a remote host, maps the agent's hook reports to atc's state kinds, reads the
agent's session names, builds its resume command, declares whether it supports transcript reads, a
headless capability and a message tap, and sets how a submitted line is typed.

[Agent integration](./agent-integration.md) covers how each agent reports to atc, and
[sessions](../daemon/sessions.md) covers what the core does with the reports.

## The registry

The config's `agents` map is the registry. It holds exactly the agents atc offers, one adapter per
entry in file order, keyed by the entry's id, and each entry's kind picks the CLI it drives: Claude
Code, Codex or Grok. Several entries can share a kind, such as two Codex entries with different
arguments. A session records its agent by id, so the daemon finds the session's adapter by that id
for every later step, and a fleet row whose id the registry no longer holds refuses to revive and
never comes back under another agent.

A Claude Code entry with a base URL is a gateway agent: the Claude Code CLI pointed at a
Claude-compatible backend. It gets its own picker row, its own fleet rows and its own generated
settings file, which carries the backend's URL. The terminal spawn and a headless turn both take
that file, so a gateway session ejected to a headless run stays on its backend. The credential never
goes in the file: a helper command supplies it, or impd's broker on an imp
([runtime auth](../execution/runtime-auth.md)).

## Hook state

An adapter reads each hook line as the events it means for the session, and reading a line can
depend on earlier lines, such as which prompt is the latest one. The daemon holds that state for the
adapter, one value per session: it passes the value the adapter returned for a session's previous
line back with that session's next line, and the value starts empty each time the session's terminal
boots. An adapter therefore keeps no state of its own, and one session's lines never change how
another session's lines read.

## Choosing an agent

The spawn picker asks the daemon for its agents as it opens and lists only those the daemon reports
as able to start on some target, so every row is a session that can start. An agent whose binary is
missing from the daemon's host still shows up when a remote target, such as an imp, can run it. The
daemon resolves each binary on its own host, and a remote daemon's menu shows what that host and its
remote targets can run. A picker with one row is no choice, so the flow takes that agent without
showing the picker. The opening selection is the last agent the owner spawned on purpose, which the
daemon records when that spawn's agent reports its start, so a fleet restore never changes it. An
MCP spawn without an agent ignores that value and runs Claude Code.

At the target step, the owner can pick only a target in the agent's `spawnTargets` that can run the
chosen source, and sees an unavailable target as a row they can't pick. The flow takes a lone target
without a picker ([targets](../execution/targets.md)).

The agent listing holds what a caller needs to know about each agent: its kind, whether its binary
is installed, whether it takes its credential from impd's broker, the targets a spawn of it can
start on, and one flag each for spawning, transcript reads, messages, attaching, screen reads and
input. Only a target whose provider runs sessions on the daemon's machine needs the binary on that
machine. A remote target, such as an imp, runs the agent inside its guest, so the daemon accepts a
spawn there whether or not the binary resolves on the daemon's machine. The kind is an open string,
so a caller accepts a kind it has not seen. The listing never holds an environment value, a
credential, a helper command or a base URL.

## Spawn options

A spawn through `session.spawn` can set a model, a reasoning effort, a permission mode and skill
folders. A spawn through the `atc_session_spawn` MCP tool can set only the model and the effort. The
daemon checks each value against the options the agent listing advertises for that agent, so a spawn
accepts exactly what the listing shows. An agent entry can set the same four. The spawn's model,
effort and permission mode replace the entry's, and the session gets the entry's skills, then the
spawn's. The daemon checks an entry's values when it loads the config, and a spawn's when the spawn
arrives. The session's descriptor shows the model, effort and permission mode it runs, and the
listing marks `outputSchema` as supported for each agent with headless turns.

An option the agent's CLI has no way to take is unsupported, and the daemon refuses a spawn that
sets it rather than dropping the value, so a caller never believes a model was applied when it was
not. A permission mode or an effort that the harness can't honour refuses the spawn with
`unsupported_operation`: Codex honours only `default` and `bypassPermissions`. A gateway agent marks
its effort as unverified, since the backend behind the CLI may ignore it. Codex lists no closed set
of effort levels, since each model advertises its own, so atc passes Codex any effort as
`model_reasoning_effort`.

Each value reaches the CLI as its own argument, never through a shell, and replaces any model,
effort or permission mode in the entry's configured arguments for that session alone. When neither
the spawn nor the entry's fields set a model or an effort, a Claude headless turn keeps the
`--model` or `--effort` in the entry's `args`, as its terminal does. Grok lets `--yolo` or
`--always-approve` win over a `--permission-mode`, and `--disallowed-tools` win over `--tools`, so a
session's permission mode drops the first two from the entry's arguments, and its tools drop the
third. A Codex App Server session gets the effort and the permission mode on each turn the bridge
starts, since the terminal's flags reach only the turns the terminal starts.

atc copies each skill folder into the session's own folder at launch. It refuses a skill folder that
links a file or folder outside itself with `bad_args`, since a remote session would get a copy of
what the link names. Claude loads the copies as a plugin folder of their own. A Codex or Grok
session with skills runs under an agent home of its own, whose skills folder holds the session's
skills, then each of the owner's that no session skill shadows. A Codex App Server session with
skills runs its server under that home. A Codex or Grok terminal without skills runs under the
owner's home.

The fleet row stores the merged values, so a restore, an adopt and a headless turn run the session
with the options it started with, and a session spawned without them keeps the configured behaviour.

## Plugin folders

A Claude or gateway spawn can also name plugin folders, which Claude Code loads for that session
alone through one `--plugin-dir` each, after atc's own mod and after the folders the entry's config
sets. A spawn's folders add to the config's folders and never replace them. Both lists follow one
path contract, so a folder the config names and the same folder a spawn names are checked and loaded
alike:

1. The config check and the spawn check take a path that is absolute or starts with `~/`, holds no
   control character, and has no `..` segment. After a symlink, the filesystem takes `..` to the
   parent of the link's target, while a reading of the text drops the link, and Claude Code may read
   either way, so atc refuses the segment.
2. The daemon expands a leading `~/` to its user's home and drops empty and `.` segments, so a
   folder written two ways loads once. It reads no symlink while it does so, so each launch loads
   the folder a symlink points at when that launch runs.
3. The fleet row stores the spawn's own folders in that form. The adapter reads the config's folders
   when the daemon starts and again on each
   [reload](../../guides/configuration/agents.md#reloading-without-a-restart). Every launch after
   that loads the new list, a restored session's included, while a running session keeps its own.
4. Each launch checks the config's folders and the session's own together, before it changes
   anything. A path that does not exist or is not a folder on the daemon's machine is refused as
   `bad_args`, naming the path. Any folder on a target that runs the agent on another machine is
   refused as `unsupported`, because the daemon cannot see that machine's paths. For the same
   reason, the agent listing leaves remote targets out of the spawn targets of an agent whose config
   sets folders.

The daemon runs this folder check at every launch:

| Launch         | A refusal leaves                                            |
| -------------- | ----------------------------------------------------------- |
| Spawn          | no session and nothing started on the target                |
| Restore        | the session listed as refused, with the path                |
| Adopt          | the stopped terminal or the running headless turn as it was |
| Eject          | the terminal running                                        |
| Headless input | the session idle, with no turn started                      |

The command that resumes a session outside atc carries both lists in the same order.

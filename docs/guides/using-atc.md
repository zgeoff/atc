# Using atc

Run `atc` in a terminal. The first run starts the daemon, unless a systemd unit runs it as the end
of this guide says. The daemon hosts every session you spawn, so quitting atc leaves your sessions
running.

With no session attached, atc shows home. Home shows the `atc` wordmark, a line that counts the
sessions in your session list and the ones that need you, and the keys you press next:

- `Ctrl-Space` opens the [session list](#the-session-list).
- `n` [spawns a session](#spawning-a-session).
- `R` [restores the fleet](#restarting-the-daemon): it starts again each session that your local
  daemon saved and that has stopped. Home lists `R` only while such a session exists.

`u` restarts the daemon when home shows `⟳ update ready`.

Below the keys, home shows atc's notices on one line, such as `⟳ update ready` or
`⟳ waiting for daemon`. When you opened a daemon other than your local one, the line starts with its
name, as `@<name>`.

## Spawning a session

Press `n` to spawn a session: pick a daemon when
[a remote daemon is connected](#opening-every-daemon-at-once), pick an agent, pick a directory or a
repository, give it a name, and type a first prompt if you have one. The session takes the whole
screen, and you work in it as you would in a plain terminal.

Each text field of the picker, such as the name or the first prompt, takes these keys:

| Key                    | Action                                    |
| ---------------------- | ----------------------------------------- |
| `←`, `→`               | move the cursor one character             |
| `Option-←`, `Option-→` | move the cursor one word (`Alt` on Linux) |
| `Ctrl-W`               | delete the word before the cursor         |
| `Ctrl-U`               | clear the field                           |

A word ends at a space or a `/`, so `Ctrl-W` on `~/repos/atc/` leaves `~/repos/`.

Use the [`keymap` setting](./configuration.md#keymap) to pick how `Esc` and the other keys work.
With `"keymap": "standard"`, the keys above are all a field takes, and `Esc` goes back a step. With
the default, `"keymap": "vim"`, a field starts in insert mode, which takes the keys above except
`Esc`. `Esc` moves the field to normal mode. For what `Ctrl-U` and the other keys do there, see
[Vim keys in a text field](#vim-keys-in-a-text-field). Set `"keymap": "standard"` to keep one `Esc`
per step.

The agent picker lists each agent that some target can start, either because the daemon finds its
binary or because a remote target runs it. The picker opens only when it lists more than one agent.

After the agent, the picker shows one list that holds every directory and repository the daemon's
sources offer, grouped by source in the order of the `sources` map in `config.json`. The directories
come first in their group: the directory you ran `atc` from, then atc's spawn history, every project
under the roots in `config.json`, and your [zoxide](https://github.com/ajeetdsouza/zoxide) list when
zoxide is installed. A repository row starts with its source id, such as `github:acme/app`. While a
source lists, the list shows the grey row `<source id>: listing…` in place of its rows, where
`<source id>` is the source's key in `sources`, and a failed listing shows its error in that row. A
daemon that offers no source gets a refusal in place of a list, as the
[sources guide](./configuration/workspaces.md#sources) describes.

Typed text fuzzy-matches every row of the list, the source name in a repository row included. Type
`github` to narrow the list to the GitHub rows and any local directory whose path also matches. No
key jumps between sources. A typed path, one that starts with `/`, `~` or `.`, lists only the
directories it completes to, as a shell does. Press `Tab` on a directory row to put that directory
in the input with a `/` at the end, so the list shows what is inside it. On the folder you typed,
which heads the list, `Tab` does nothing. It does nothing on any other row either, and neither does
`Shift+Tab`, which the agents use to change their own mode. Enter on a directory opens the name
step. Enter on a repository opens the target step when more than one target takes a workspace, and
then the ref step. Esc on the target step returns to the list with the repository still selected.

The GitHub rows hold up to 500 repositories that your `gh` account can access, the most recently
pushed first: your own repositories, and the ones you reach as a collaborator or an organization
member. They show at once from the copy atc kept the last time it listed them, with its age in the
list's title, and atc lists them again in the background and swaps the fresh rows in when they
arrive. atc keeps that copy for a day, across client restarts; an older copy is dropped, and the
list shows the `github: listing…` row until a fresh list arrives. Press `Ctrl-R` to list every
repository source again, for example after you create a repository.

Three typed forms reach past the listed rows when you press Enter:

- An account or organization name and a slash, such as `acme/`, lists that account's repositories in
  place of the GitHub rows.
- `owner/repo` or `github:owner/repo` picks that repository, even when the list holds only a
  repository whose name starts with the same text.
- A git URL, such as `https://example.com/acme/tool.git`, picks the repository at that URL.

A typed path always opens a directory. To spawn a repository on the daemon's host from its path,
type it as a `file://` URL, which works when `workspaces.gitTransports` holds `file`. See
[sources and destinations](../architecture/execution/workspaces.md#sources-and-destinations) for how
the daemon uses a path as a workspace source.

### Vim keys in a text field

In insert mode, you type text into the field. Press `Esc` to enter normal mode, which steps the
cursor back one character and shows `NORMAL ·` at the start of the hint line. In normal mode, `Esc`
goes back a step or cancels the picker, as it does under `standard`. `Enter` submits in both modes.
A key with no command does nothing.

In normal mode, type a count before most keys: `3w` moves three words, and `2dw` deletes two. A
count may also come after an operator: `d3w`. A count before `i`, `a`, `I` or `A` types the text you
enter that many times, unless you move the caret with an arrow key before `Esc`. A count before `.`
replaces the count of the change it repeats. A counted insert or a paste adds whole copies only
while the field stays within 100,000 characters.

| Keys                      | Action                                                                  |
| ------------------------- | ----------------------------------------------------------------------- |
| `h`, `l`, `←`, `→`        | move one character                                                      |
| `w`, `b`, `e`             | move to the next word, the previous word, or the end of the word        |
| `W`, `B`, `E`             | the same, where a word is any run without whitespace                    |
| `0`, `^`, `$`             | move to the start, the first non-blank character, or the end            |
| `f`, `t`, `F`, `T` + char | move onto, or up to, the next or previous occurrence of the character   |
| `;`, `,`                  | repeat the last `f`, `t`, `F` or `T`, in the same or the opposite way   |
| `d`, `c`, `y` + motion    | delete, change or yank the text the motion covers                       |
| `dd`, `cc`, `yy`          | delete, change or yank the whole text                                   |
| `iw`, `aw`, `iW`, `aW`    | after `d`, `c` or `y`: the word under the cursor, without or with space |
| `i"`, `a"`, `i'`, `a'`    | after `d`, `c` or `y`: the text inside, or around, the quotes           |
| `x`, `X`                  | delete the character under the cursor, or before it                     |
| `s`, `S`                  | change the character under the cursor, or the whole text                |
| `D`, `C`                  | delete or change to the end                                             |
| `r` + char                | replace the character under the cursor                                  |
| `~`                       | swap the case of the character under the cursor                         |
| `p`, `P`                  | paste the last deleted or yanked text after, or before, the cursor      |
| `i`, `a`, `I`, `A`        | enter insert mode at the cursor, after it, at the start, or at the end  |
| `u`, `Ctrl-R`             | undo or redo a change                                                   |
| `.`                       | repeat the last change, including the text you typed in insert mode     |

Each field has its own register, which `d`, `c`, `x`, `s` and `y` fill. A word in `w`, `b` and `e`
is a run of letters, digits and underscores, or a run of other punctuation. In insert mode, a space
or a `/` still ends a word, as above. One `u` undoes one change made in normal mode, or one visit to
insert mode. A text field has no visual mode, named registers, marks, macros or `:` commands.

In insert mode, the text you type filters the directory list, and the target step takes no text. In
normal mode, a step with a list, such as the directory list or the target step, takes these keys:

| Key                | Action                                      |
| ------------------ | ------------------------------------------- |
| `j`, `k`, `↓`, `↑` | move the selection                          |
| `gg`, `G`          | select the first or the last row            |
| `Ctrl-D`, `Ctrl-U` | move the selection half a window down or up |
| `Enter`            | select the row                              |
| `/`                | clear the filter and enter insert mode      |
| `i`, `a`, `I`, `A` | enter insert mode on the field's text       |

The other normal-mode keys edit the text of the field. `Tab` completes a directory row in both
modes, and `Ctrl-R` refreshes the listings when there is no change to redo.

## The session list

`Ctrl-Space`, the leader key, opens the session list as a panel over the session you are attached
to, or over home, the screen atc shows with no session attached. The session stays attached and
keeps drawing, dimmed, behind the panel. Each row carries a state mark, and the sessions that need
you sort to the top:

| Mark | State                                  |
| ---- | -------------------------------------- |
| `◆`  | needs you: a prompt or question waits  |
| `⠋`  | running: the mark is a turning spinner |
| `✓`  | turn done                              |
| `○`  | exited                                 |

| Key          | Action                                                        |
| ------------ | ------------------------------------------------------------- |
| `Ctrl-Space` | open or close the list                                        |
| `Esc`        | close the list                                                |
| `Tab`        | attach the session that needs you most                        |
| `Enter`      | attach the selected session                                   |
| `/`          | filter by name or directory                                   |
| `g`          | group by repository, then by place, then list flat again      |
| `f`          | jump to a session by the letters of its name                  |
| `i`          | go home                                                       |
| `K`          | kill a live session, which stays listed; end an exited one    |
| `P`          | start an exited session's agent again, with its conversation  |
| `X`          | end the selected session: stop it and remove it from the list |
| `p`          | pin or unpin the selected session                             |
| `y`, `Y`     | copy a command that resumes the session outside atc           |
| `q`          | quit the client; sessions keep running                        |
| `?`          | show help with every other key                                |

With `"keymap": "vim"`, the default, press `G` to select the last row, and `Ctrl-D` or `Ctrl-U` to
move the selection by half the session rows the list shows. The list has no `gg`, because `g` cycles
the grouping. The filter you open with `/` takes text only: `Esc` closes it.

Each row shows, after its mark, the session's name, its place, its repository, its agent, its
message (the last status the agent reported) and how long it has been in its state. A place is the
machine a session runs on, such as your own machine or an imp, a cloud machine atc can start for a
session, as [targets](./configuration/targets.md) describes. Set `list.grouping` in
[the config](./configuration.md) to pick the grouping the list opens with: `flat`, `repo` or
`place`.

To jump to a session, press `f`, then type a letter you can see in its name. Rows without that
letter fade, and each further letter you type narrows the rows. When one row is left, atc attaches
it. When several are left, atc writes an amber letter over the letter just after your match: after
`t`, `tui-beautiful` shows as `tai-beautiful`, with `a` in amber. Press that letter to attach the
row. `Esc` leaves jump and keeps the list open.

Press `K` and answer `y` to kill a session: its agent stops, and the session stays in the list as
exited, so you can attach it again later. On an imp, `K` puts the imp to sleep with the agent
inside, and attaching the session again wakes it where it left off. Press `K` again on the exited
session to end it.

Press `X` to end a session in one step: atc does what `K` does, then removes the session from the
list for good. Answer `y` to the `end <name>?` question to go ahead, or any other key to keep the
session. When ending the session also deletes its machine, such as an imp, the question names the
machine. You can end a pinned session, or a sub-session of a pinned one, without unpinning it. The
list stays open after an end, so you can go on to the next session. When the session's machine
sleeps, atc tells you to attach the session to wake the machine, then end it.

When you end a session, atc also removes the workspace folder that atc cloned for it. atc keeps a
workspace folder that holds work found nowhere else, such as an unpushed commit.
[Cleanup when you forget a session](./configuration/workspaces.md#cleanup-when-you-forget-a-session)
lists every reason atc keeps one, and where the list shows it.

While no `K` or `X` question is open, `y` copies a shell command that resumes the selected session
outside atc, and `Y` copies it and then kills the session here. Only a session on the daemon's own
machine has that command, because the session's folder and settings file exist only where its agent
runs. For a session on an imp or another remote target, or for an agent that cannot resume outside
atc, the session's message column shows why, and `Y` kills nothing.

While you are attached, the last row of the terminal shows the fleet bar: a label for each place, a
glyph for each of its sessions (`◆` needs you, a spinner running, `✓` done, `○` exited), and at the
right end how many sessions need you, then the leader key. The place of the session you are in comes
first. The fleet bar is atc's own row: atc adds nothing to Claude Code's status line, which shows
only what you configured for it.

When atc runs inside zellij or tmux, give the pane locked mode, so the leader key reaches atc.

## Grok and Codex hooks

Claude Code sessions report their state on their own. Grok and Codex take a one-time hook install,
which atc prints and leaves to you:

```bash
# Grok
mkdir -p ~/.grok/hooks
atc grok-hooks > ~/.grok/hooks/atc-reporter.json

# Codex: merge the output into ~/.codex/hooks.json, then trust it once in the Codex TUI
atc codex-hooks
```

The [configuration guide](./configuration/hooks.md) covers both installs.

## Agents that drive agents

`atc mcp` exposes the fleet as MCP tools, so an agent can spawn, drive and read other agents. A
session spawned this way from inside an atc session on your local daemon lists under the session
that spawned it, or under that session's parent when it is a sub-session, and is killed with the
session it lists under, unless the spawn passes `detached`. Each agent keeps its own MCP config, so
register the server once per agent:

```bash
claude mcp add --scope user atc -- atc mcp
codex mcp add atc -- atc mcp
grok mcp add atc -- atc mcp
```

A Claude Code or Codex session that is running loads the server only after it restarts. A running
Grok session loads it when you press `r` in its `/mcps` list.

To give an agent the fleet of a daemon on another host, add `--daemon <name>` with a name from the
config's [`daemons` key](./configuration.md#remote-daemons), under a server name of its own:

```bash
claude mcp add --scope user atc-box -- atc mcp --daemon box
```

That server calls only the named daemon and never starts your local one. A session it spawns is a
top-level session on that daemon, because the session that spawned it lives on your local daemon.

A Claude Code session on an imp reaches no daemon socket, so it gets atc only when its spawn grants
it. Pass `atcAccess` to `atc_session_spawn` with the scopes the session needs, such as
`["read", "message", "spawn", "kill"]`. The session then reaches itself, the sessions it spawns, and
its parent for messages alone, and it can grant a sub-session no scope it lacks itself
([a session's atc access](../architecture/access/request-authority.md#remote-session-grants)).

`atc_message_send` queues a message for a Claude Code session, or for a Codex session on an
[App Server](./configuration/agents.md#codex-sessions-that-take-messages), which reads it in a new
turn or inside the turn it is running. The session answers the message with its `answer` tool, or
else with that turn's final output once the turn ends, and `atc_message_get` returns the answer.
When the sender is itself one of those sessions in atc, the outcome also arrives in the sender's
conversation as an `<atc-answer>` notice, so the sender needs no `atc_message_get` call. Claude Code
shows the agent a relayed message as one a plugin sent, not as your own prompt, so name every write
an unattended session must make, such as a push or a pull request, in its launch prompt, where its
auto-mode classifier reads your request.

To restart the agent process of a session on this machine, such as after a change of the account it
signs in with, a coordinating agent calls `atc_session_stop` and then `atc_session_adopt`, which
does what `P` does in the list. The stop ends the process, and the adopt starts a new one with the
conversation resumed. On an imp, the same two calls suspend and resume instead: a stop of a session
that owns its imp puts the host to sleep with the agent process inside, and the adopt wakes the host
and attaches that same process, so it keeps the login it started with. When the host's runtime auth
moved to a newer revision after that process started, such as through `atc_session_auth_rebind`, the
adopt instead ends the process and starts a new one, with the conversation resumed, under the new
revision's settings.

Around a stop and an adopt:

- The daemon refuses a message to a stopped or sleeping session with `session_dead` until the adopt
  starts or resumes it.
- If the daemon returns `auth_rebind_required` on adopt because the auth profiles changed, run
  `atc session rebind <session_id>` or call `atc_session_auth_rebind`, then adopt again.
- A pin never blocks an adopt.
- A client of the [remote MCP server](./remote-mcp.md) needs the `kill` scope to stop and the
  `spawn` scope to adopt, and may adopt only a session on a target its grant reaches.

## Sending a session a message from a script

`atc send` puts a message into a session's inbox from a shell script, a cron job, a CI step or a git
hook. `atc message get` reads a message by its id. Neither command starts a daemon: with none
running, both exit 4 within 10 seconds.

```bash
# The text is an argument, or stdin when it is `-` or absent.
atc send planner "Start the daily triage" --key "triage-$(date +%F)" --from cron
git log -1 --format=%B | atc send reviewer - --key "commit-$(git rev-parse HEAD)"

# Wait for the answer, which `atc send` prints on stdout.
atc send release-bot "Is main green to tag?" --wait --timeout 600
```

The first argument is a session id or the exact name of one session. A name that no session holds,
or that several hold, exits 3, so pass an id then. `atc send` prints the message id, or with
`--wait`, the answer. The agent sees the message as from `atc-send`, or from the name you give with
`--from`. `--owner` sends it as the owner, and `--daemon <name>` sends to a daemon from the config's
[`daemons` key](./configuration.md#remote-daemons). `--json` prints one JSON object on stdout for
each outcome.

Pass `--key` so a retry sends once. Without it, `atc send` makes a key and prints it on stderr as
`atc send: key <key>`. Run the command again with the same key and text, within 24 hours, to replay
the first message and resume the wait. The command never resends on its own.

A script branches on the exit status alone:

| Status | Meaning                                                  | Next step                                |
| ------ | -------------------------------------------------------- | ---------------------------------------- |
| 0      | sent, or with `--wait`, answered                         | none                                     |
| 1      | the daemon refused, or the `--daemon` entry is unusable  | fix the cause, then send under a new key |
| 2      | usage error                                              | fix the command line                     |
| 3      | no session, or several, for the argument                 | pass an id                               |
| 4      | the daemon was not reached, or gave no reply             | run again with the same `--key`          |
| 5      | nothing was delivered under the key                      | send again under a new key               |
| 6      | the command cannot tell whether it delivered the message | check with `atc message get`             |
| 7      | the message ended unanswered, which is final             | send again under a new key, if you want  |
| 8      | `--wait` timed out and the message is still pending      | run `atc message get <id> --wait`        |

After a status 8, or when you hold only a message id, run `atc message get <id> --wait` to resume.
It prints the status on the first line, then the answer. It exits 0 for a queued, delivered or
answered message, 7 for an unanswered one and 8 when `--wait` times out. A session that has no live
process refuses the send with `session_dead`: start it with `atc session adopt <session_id>`.

## Restarting the daemon

When the daemon restarts, it restores the fleet by itself, and every session resumes from its
transcript. Set `restoreFleetOnRestart` to `false` to wait for `R` on the home screen instead.

After you upgrade atc, home shows `⟳ update ready` below its keys, and `u` restarts the daemon and
restores the fleet when you are ready. When the running daemon runs an older major version, atc asks
before it restarts the daemon, since the restart ends every local session's process and each running
turn with it. When your client is the older side, such as a TUI you opened before the upgrade, atc
exits and tells you to reopen it, and the daemon keeps running.

To restart from a script or from inside a session, run:

```bash
atc daemon restart
```

The command stops the daemon, starts one in its place, restores the fleet, and prints
`restored <n> of <m>` with each session that failed. It exits 0 when every stored session came back
on the new build, and 1 otherwise.

- `--dry-run` prints what the restart would stop, and which sessions are mid-turn, then stops.
- `--timeout <seconds>` caps the wait for the restored fleet.
- `--listen` and `--token-file` override the listener flags the new daemon takes from the old one.

A session that is mid-turn loses that turn. See
[daemon replacement](../architecture/sessions/recovery.md#daemon-replacement) for how the restart
works.

## Opening a remote daemon

Run `atc --daemon <name>` to open the fleet of a daemon on another host instead of your local one.
The name selects an entry in the config's [`daemons` key](./configuration.md#remote-daemons), which
holds the daemon's address, the principal you act as, and where your token comes from. The status
bar shows `atc@<name>` while you are on a remote daemon.

The TUI connects to that daemon alone and never starts, finds, or falls back to your local one. When
the daemon is unreachable, refuses your token, or runs another major version, `atc` exits 1 with the
daemon's name, its address, and for a mismatch both builds and major versions. A connection that
drops after the TUI opens shows `⟳ waiting for daemon` and reconnects when the daemon answers again.
A reconnect that the daemon refuses, such as one with a token it no longer holds, exits 1 with the
refusal.

atc cannot restart a daemon on another host, so the TUI never offers `u` there: restart it on its
own host. A principal may not restore the fleet, so `R` restores nothing on a remote daemon.

The spawn picker lists, completes, and resolves directories on the daemon's host, through the
daemon's directory source. On a remote daemon, it leaves out the directory you ran `atc` from, a
typed `~` stands for the home of the user the daemon runs as, and a typed relative path reads from
that home. The roots and the zoxide list it shows are the daemon's own.

## Opening every daemon at once

Run `atc` with no `--daemon` flag after you add entries to the config's
[`daemons` key](./configuration.md#remote-daemons), and the list shows the sessions of your local
daemon and of each entry. A remote row starts with its daemon's name, and a local row has no name.
With no entries, the list shows your local daemon alone.

A remote daemon you cannot reach shows as one line with its name and its state, and the list hides
its rows. `down` means unreachable or dropped, and atc retries within seconds. `unauthorized` means
the token is missing or refused, and `mismatched` means another major version. atc retries both
every 30 seconds, so fixing the token or upgrading the daemon heals the link. A remote daemon never
ends atc.

Each action on a row goes to the daemon that holds the session. When that daemon is not up, atc
sends nothing and shows a notice with its name and state. See
[TUI session keys](../architecture/requests/daemon-routing.md#tui-session-keys) for how the TUI
routes actions.

`n` asks which daemon to spawn on when a remote daemon is up beside the local one. The later steps
list that daemon's directories, agents and targets. A remote daemon leaves out the directory you ran
`atc` from, and `~` stands for its home. The new session attaches on that daemon. If the daemon
drops while you pick, the picker closes and atc shows a notice with its state. `u` and `R` act on
your local daemon only.

## Running the daemon under systemd

`atc daemon` runs the daemon in the foreground. Install it as the `atc-daemon.service` user unit,
and every client waits for that unit's daemon instead of starting one of its own. Start the unit
with `systemctl --user start atc-daemon.service`, and remove the unit file to return to automatic
startup. The [remote MCP guide](./remote-mcp.md#running-under-systemd) gives a unit file.

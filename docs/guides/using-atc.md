# Using atc

Run `atc` to open the terminal UI. Press `n` to start an agent in a project, then use the session
list to switch between agents. You can close the UI and return later because the daemon keeps your
sessions running. To reach a session from a script or another agent, send it a message.

## Spawning a session

1. Press `n` on the home screen or in the session list. Choose a daemon or agent if the picker
   prompts you. If your agent is missing, check where it is installed and check the daemon's
   [agent](./configuration/agents.md) and [target](./configuration/targets.md) settings.
2. Choose a directory or a repository. Press `Tab` on a directory result to look inside it. Choose
   where to run the session if the picker asks for a target. For a repository, pick the ref and
   confirm where to create the workspace. When you can't find a repository in the list, type its Git
   URL. For a repository on the daemon host, use a `file://` URL and enable the `file` transport.
   See [Sources and workspaces](./configuration/workspaces.md#sources).
3. Enter a name and an optional first prompt. The UI opens the terminal for an interactive session.
   If the picker shows warnings after the spawn, read them and press `Enter` to attach.

If you just created a repository, press `Ctrl-R` in the picker to refresh the listings. In Vim
normal mode, press `Ctrl-R` to redo an edit when there is one to redo.

### Vim keys in a text field

If you see `NORMAL` after pressing `Esc`, press `Esc` again to go back. To go back with one press,
set `"keymap": "standard"` in `~/.config/atc/config.json` and reopen atc.

## The session list

1. Press `Ctrl-Space` to open the list. If the key does nothing, check whether your terminal or
   multiplexer takes it. In Zellij, switch to Locked mode. In tmux, free the binding or pick another
   key. Set `"leader": "ctrl-]"` in `~/.config/atc/config.json` and reopen atc to use `Ctrl-]`
   instead.
2. Select a running terminal session and press `Enter` to attach. Press `?` in the list to see the
   other keys.
3. If you need the result of a headless turn, wait for it to finish before pressing `P`. When you
   press `P`, atc stops the turn before trying to open a terminal, even if the terminal fails to
   open. To open a terminal for a resumable session that has exited or is running headless, select
   it and press `P`. Some agents, such as pi, only run headless. See
   [Mode handoffs](../architecture/sessions/turns.md#mode-handoffs).
4. Press `q` in the list to close the UI and leave sessions running. The next time you open atc,
   press the leader key to get back to the list.

If you're finished with a session, check that you have saved your work before you press `X` and
confirm. Ending a session removes it from the list and can remove its cloned workspace or its host.
See [Workspace cleanup](./configuration/workspaces.md#cleanup-when-you-forget-a-session).

## Opening every daemon at once

1. On the remote host, set up the [daemon listener](./gateway.md#the-daemon-listener). In that
   daemon's `~/.config/atc/config.json`, grant your principal access to the targets you need. To
   grant `desk` access to the `local` and `review` targets, merge the following block and restart
   the remote daemon. See
   [Daemon connection and target grants](../architecture/access/request-authority.md#daemon-connection-and-target-grants).

   ```json
   {
     "principals": {
       "desk": { "targets": ["local", "review"] }
     }
   }
   ```

2. On the client, merge a `daemons` entry into `~/.config/atc/config.json`. Use the listener address
   and principal from step 1. Point `tokenFile` at a file containing a token accepted by that
   listener, or use `tokenCommand` in its place. For `tokenCommand`, supply the command and its
   arguments as an array. atc runs the command and reads the token from stdout.

   ```json
   {
     "daemons": {
       "box": {
         "address": "100.64.0.7:8415",
         "principal": "desk",
         "tokenFile": "~/.config/atc/box-token"
       }
     }
   }
   ```

3. Run `atc` to see local and remote sessions in one list. Run `atc --daemon box` to open the remote
   fleet by itself. When you spawn on a remote daemon, choose a directory on that daemon's host. A
   path starting with `~` uses the home directory on that host.
4. If the combined list shows a remote daemon as unavailable, check its listener, principal and
   token. The local list stays usable while atc retries the remote connection. If the remote
   connects but a session is missing, check the principal's target grants on that daemon.

For a client that connects over HTTP, follow [Remote MCP](./remote-mcp.md).

## Grok and Codex hooks

Install the hooks on the machine where you run the terminal session. Use the agent home for that
session so atc can show when the agent needs you. For Claude Code, atc configures reporting when it
starts the session. For [brokered Codex on an imp](./configuration/codex-subscription.md), atc
writes the hooks into the session's Codex home.

1. For Grok, create the hooks directory and write the atc hook file. The command replaces an
   existing `atc-reporter.json`. When the session uses `GROK_HOME`, use that directory in place of
   `~/.grok`.

   ```sh
   mkdir -p ~/.grok/hooks
   atc grok-hooks > ~/.grok/hooks/atc-reporter.json
   ```

2. For Codex, run `atc codex-hooks` and merge the printed entries into `~/.codex/hooks.json`. When
   the session uses `CODEX_HOME`, edit `hooks.json` there. Open Codex in that home, review the hooks
   and approve them so Codex runs them.
3. After upgrading atc, regenerate the hook entries if the installed hook commands lack `--agent`.
   Replace the old entries to prevent a nested agent of a different kind from reporting as its
   parent. If a nested agent of the same kind still reports as its parent, launch it with
   `ATC_SESSION_ID` and `ATC_SOCKET` removed from its environment. See
   [Hook reports](../architecture/sessions/agent-integration.md#hook-reports).

## Agents that drive agents

1. Register `atc mcp` in each agent CLI you want to use. Run the line for your agent, then open a
   fresh agent session so it loads the server.

   ```sh
   claude mcp add --scope user atc -- atc mcp
   codex mcp add atc -- atc mcp
   grok mcp add atc -- atc mcp
   ```

   To connect the agent to a named daemon, register a separate server and append `--daemon box` to
   the server command `atc mcp`. For an agent on an imp that needs to call atc, grant the scopes it
   needs through `atcAccess` when you spawn it. See
   [Remote session grants](../architecture/access/request-authority.md#remote-session-grants).

2. Ask the agent to list sessions to check the connection. Choose a session that takes messages,
   such as Claude Code or
   [Codex with App Server](./configuration/agents.md#codex-sessions-that-take-messages). Ask the
   agent to send a message with `atc_message_send` and keep the returned message ID. Ask the agent
   to check the outcome with `atc_message_get`. See
   [Message delivery](../architecture/sessions/message-delivery.md).

To restart an agent in the same conversation, use `atc_session_stop` followed by
`atc_session_adopt`. If `atc_session_adopt` returns `auth_rebind_required`, run
`atc session rebind <session_id>` as the daemon owner and retry `atc_session_adopt`. See
[Runtime credentials](../architecture/access/runtime-credentials.md).

## Sending a session a message from a script

1. With the daemon running, send a message to a session by ID or exact, unique name. Pick a key for
   the message and keep it for retries. Save the message ID from stdout.

   ```sh
   atc send reviewer "Read the latest build report" --key build-report-42
   ```

2. To wait for the answer, read that message by ID. If you sent to a named daemon, use the same
   `--daemon` value to read it.

   ```sh
   atc message get <message_id> --wait
   ```

3. If the read command times out or the send command returns a message ID with an uncertain outcome,
   read the message again by ID. If you lost the connection before you received an ID, retry the
   send promptly with the same destination, text and key. If atc reports that nothing was delivered
   under the key, use a new key to send again. After the
   [key retention period](../architecture/requests/idempotency.md#retention), a retry can create
   another message.

## Restarting the daemon

1. Before you restart the local daemon, run `atc daemon restart --dry-run` to see which sessions are
   mid-turn. Wait for any turns whose results you need because atc does not replay interrupted
   prompts.
2. Run `atc daemon restart`. If atc shows an update is ready, you can open the session list and
   press `u` instead. For a remote daemon, restart it on its own host.
3. Check the session list after the restart. If you start the daemon with automatic restore off
   (`"restoreFleetOnRestart": false`), press `R` on the home screen to load saved sessions.
   `atc daemon restart` requests a restore itself. You can find a restored session running its old
   process, in a fresh terminal with the same conversation, or in the list without a terminal. A
   restored headless session waits for its next turn. If atc flags a session in the restart report,
   check its row before you try to start it again. See
   [Session recovery](../architecture/sessions/recovery.md#session-registration-and-revival).

If you run the daemon under systemd, start `atc-daemon.service` before you open the UI. The UI waits
for the service. See [Running under systemd](./remote-mcp.md#running-under-systemd) for the unit
file and [Daemon config reload](../architecture/execution/config-reload.md#settings-read-at-startup)
for which settings need a restart.

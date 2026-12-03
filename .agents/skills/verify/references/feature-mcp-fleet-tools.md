# mcp-fleet-tools

Check that you can drive a session with the tools of `atc mcp`: spawn it, see a typed line refused
while it waits on a permission, read its screen, stop it, and see it listed as exited.

Run the journey on a `local` run where `doctor` has succeeded. Steps 2 and 3 of
[Check a change](../SKILL.md#check-a-change) start one, and each later journey reuses it. Run the
lines in order, and check each value in End state when its command returns.

- Treat a line as failed when its command exits non-zero, or when `mcp call` gives
  `data.isError: true`, except for the type call. `bun verify mcp call` exits 0 when the tool fails,
  and puts the tool's reason in `data.content`.
- After a failed line, run the last line, `action forget-session`, as
  [Journey commands](journey-commands.md#sessions) says, and skip `done` on this pass. Then go on as
  step 5 of Check a change says.
- Replace `<home>` with `data.endpoints.home` from `up`: the folder the session runs in.
- Replace `<session_id>` with `data.structuredContent.id` from the spawn call.
- The stand-in claude reports a permission prompt as soon as it starts, so the session is `blocked`
  with kind `permission`, and the daemon refuses a typed line with `permission_pending`. That
  refusal is the expected result of the type call, so don't treat it as a failed line. The line
  never reaches the terminal. The stand-in draws no menu, so `atc_terminal_choose` has nothing to
  answer.

## Journey

```bash
bun verify use --feature mcp-fleet-tools
bun verify mcp call atc_session_spawn --server atc --args '{"cwd":"<home>","name":"wv-mcp"}'
bun verify mcp call atc_terminal_type --server atc --args '{"session":"<session_id>","text":"hi"}'
bun verify mcp call atc_terminal_read --server atc --args '{"session":"<session_id>"}'
bun verify mcp call atc_session_stop --server atc --args '{"session":"<session_id>"}'
bun verify mcp call atc_sessions_list --server atc
bun verify action forget-session --name wv-mcp
```

## End state

Each bullet starts from one `mcp call`. Read its values under that call's `data`.

- Each `mcp call` except the type gives `isError: false`.
- The spawn gives `structuredContent.name` `wv-mcp` and `structuredContent.state` `working`.
- The type gives `isError: true` and `structuredContent.code` `permission_pending`. It is the one
  call that gives an error.
- The read gives a `content` text item that holds the line `FAKE_CLAUDE_UP`, and no line `GOT:hi`.
- The stop gives `structuredContent.stopped: true`.
- In `structuredContent.sessions` of the list, the session whose `id` is `<session_id>` has `state`
  `exited` and `alive: false`.

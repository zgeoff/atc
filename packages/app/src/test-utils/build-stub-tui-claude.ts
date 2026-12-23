export interface StubTUIClaudeOptions {
  // the command that a run with `-p` first, a headless turn, execs with its arguments
  readonly headless?: readonly [string, ...string[]];
}

// `shared` gives every stand-in the agent session id `fake-1` and a transcript path with no file,
// which the tests assert. `reportGapSeconds` is the wait before each report after SessionStart. `per-session` gives each one its own id and writes its transcript, as real
// Claude does, so atc never reads two stand-ins as one conversation, and a revive can resume one.
export function buildStubTUIClaude(
  cliEntry: string,
  agentSessionIDs: 'shared' | 'per-session' = 'shared',
  reportGapSeconds = 0.3,
  options: StubTUIClaudeOptions = {},
): string {
  const shared = agentSessionIDs === 'shared';
  const sessionID = shared ? 'fake-1' : 'fake-$ATC_SESSION_ID';
  const transcript = shared ? '$HOME/fake-transcript.jsonl' : '$HOME/fake-transcript-$SID.jsonl';
  const writeTranscript = shared ? '' : ': >> "$TRANSCRIPT"\n';
  const report = `"${process.execPath}" "${cliEntry}" hook-report`;
  const tap = `"${process.execPath}" "${cliEntry}" tap --session "$ATC_SESSION_ID"`;

  const headless =
    options.headless === undefined
      ? ''
      : `if [ "$1" = "-p" ]; then exec ${options.headless.map(quoteShellWord).join(' ')} "$@"; fi\n`;

  return `#!/usr/bin/env bash
${headless}ARGS="$*"
SID="${sessionID}"
TRANSCRIPT="${transcript}"
# The path goes into JSON, so its quotes and backslashes are escaped.
TRANSCRIPT_JSON=$(printf '%s' "$TRANSCRIPT" | sed 's/[\\\\"]/\\\\&/g')
${writeTranscript}# Real Claude reports SessionEnd when it is killed, and an eject waits for that report. The kill
# closes the terminal, which sends SIGHUP to the reporter too, so the reporter ignores SIGHUP.
end() {
  trap '' HUP TERM
  printf '{"hook_event_name":"SessionEnd","session_id":"'"$SID"'","reason":"other"}' | ${report}
  exit 0
}
trap end HUP TERM
case "$ARGS" in *--resume*)
  if [ -f "$HOME/fake-claude-hold-resume" ]; then
    touch "$HOME/fake-claude-resume-held"
    while [ -f "$HOME/fake-claude-hold-resume" ]; do sleep 0.05; done
  fi ;;
esac
paint() { echo "FAKE_CLAUDE_UP args: $ARGS"; }
trap paint WINCH
paint
printf '%s' '{"hook_event_name":"SessionStart","session_id":"'"$SID"'","transcript_path":"'"$TRANSCRIPT_JSON"'"}' | ${report}
# The tap prints each message the session gets to the terminal, as one JSON line.
if [ -f "$HOME/fake-claude-tap" ]; then ${tap} & fi
if [ -f "$HOME/fake-claude-events.jsonl" ]; then
  while IFS= read -r ev; do
    [ -n "$ev" ] || continue
    sleep ${reportGapSeconds}
    printf '%s' "$ev" | ${report}
  done < "$HOME/fake-claude-events.jsonl"
else
  sleep ${reportGapSeconds}
  printf '{"hook_event_name":"Notification","session_id":"'"$SID"'","notification_type":"permission_prompt","message":"needs permission"}' | ${report}
fi
# bash 3.2 read -t takes whole seconds; a fraction times out immediately.
# A command substitution here lets a WINCH trap that lands during it fail to parse
for ((tick = 0; tick < 300; tick++)); do
  if read -t 1 -r line; then echo "GOT:$line"; fi
done
`;
}

function quoteShellWord(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

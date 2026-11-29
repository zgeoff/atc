import { readSourceEntry } from '@atc/core/test-utils/read-source-entry';
import { writeStubProgram } from '@atc/core/test-utils/write-stub-program';

export function createStubGuestCLIs(directory: string) {
  const cliPath = readSourceEntry('atc');

  const atc = writeStubProgram(
    directory,
    'atc',
    `#!/bin/sh\nexec "${process.execPath}" "${cliPath}" "$@"\n`,
  );

  const claude = writeStubProgram(
    directory,
    'claude',
    `#!/usr/bin/env bash
echo "UP:$$"
tools=on
previous=
for arg in "$@"; do
  if [ "$previous" = --plugin-dir ] && [ ! -f "$arg/.claude-plugin/plugin.json" ]; then tools=off; fi
  previous=$arg
done
while read -r line; do
  if [ "$tools" = off ]; then
    case "$line" in answer\\ *|note\\ *) echo "NO-TOOL:$line"; continue ;; esac
  fi
  case "$line" in
    start\\ *) printf '{"hook_event_name":"SessionStart","session_id":"%s","transcript_path":"/guest/only/transcript.jsonl"}' "\${line#start }" | "${atc}" hook-report --agent claude ;;
    notify\\ *) printf '{"hook_event_name":"Notification","notification_type":"permission_prompt","message":"%s"}' "\${line#notify }" | "${atc}" hook-report --agent claude ;;
    stop) echo '{"hook_event_name":"Stop"}' | "${atc}" hook-report --agent claude ;;
    nested\\ *) printf '{"hook_event_name":"SessionStart","session_id":"%s","source":"startup"}' "\${line#nested }" | "${atc}" hook-report --agent codex ;;
    forge\\ *) echo '{"hook_event_name":"Notification","message":"forged"}' | ATC_SESSION_ID="\${line#forge }" "${atc}" hook-report --agent claude ;;
    tap\\ *) "${atc}" tap --session "$ATC_SESSION_ID" >> "\${line#tap }" 2>&1 & ;;
    answer\\ *) rest="\${line#answer }"; printf '%s' "\${rest#* }" | "${atc}" answer --messages "\${rest%% *}" ;;
    note\\ *) printf '%s' "\${line#note }" | "${atc}" note --label progress ;;
  esac
  echo "GOT:$line"
done
`,
  );

  return { atc, claude };
}

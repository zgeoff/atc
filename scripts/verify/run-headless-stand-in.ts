import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isOneOf, readOptionalText } from '@zgeoff/std';
import { buildHeadlessStream } from './build-headless-stream.ts';
import type { StandInTurn } from './build-headless-stream.ts';
import { standInTurnFile, standInTurns } from './constants.ts';
import { pickAgentSession } from './pick-agent-session.ts';

type Env = Readonly<Record<string, string | undefined>>;

// The pause before each result, so a check can read the turn while it runs.
const RESULT_DELAY_MS = 2000;

// The pause after the first result of a `background` turn, before its background task wakes it.
const WAKE_DELAY_MS = 6000;

// The stand-in claude of `bun verify` runs this in place of its terminal loop when atc runs it with
// `-p`, for a headless turn. Its arguments are the atc CLI entry, then claude's own arguments.
export async function runHeadlessStandIn(
  cliEntry: string,
  args: readonly string[],
  env: Env,
): Promise<void> {
  const home = env['HOME'] ?? '';
  const session = pickAgentSession(args, env['ATC_SESSION_ID'] ?? '');
  const agentSessionID = session.agentSessionID;

  const prompt = await Bun.stdin.text();

  const unitsFile = join(home, `fake-claude-units-${agentSessionID}`);
  const transcript = join(home, `fake-transcript-${agentSessionID}.jsonl`);

  const turnText = await readOptionalText(join(home, standInTurnFile));
  const unitsText = await readOptionalText(unitsFile);

  const stream = buildHeadlessStream({
    turn: pickStandInTurn(turnText),
    agentSessionID,
    prompt,
    unitsBefore: session.isResumed ? pickUnits(unitsText) : 0,
  });

  writeFileSync(transcript, '', { flag: 'a' });

  await runHookReport(cliEntry, env, {
    hook_event_name: 'SessionStart',
    session_id: agentSessionID,
    transcript_path: transcript,
  });

  writeLines(stream.lines);

  if (stream.result !== null) {
    await Bun.sleep(RESULT_DELAY_MS);

    writeFileSync(unitsFile, String(stream.unitsAfterResult));
    writeLines([stream.result]);
  }

  if (stream.wakeLines.length > 0) {
    await Bun.sleep(WAKE_DELAY_MS);

    writeFileSync(unitsFile, String(stream.unitsAfter));
    writeLines(stream.wakeLines);
  }
}

function pickStandInTurn(text: string | undefined): StandInTurn {
  const turn = text?.trim();

  return isOneOf(turn, standInTurns) ? turn : 'result';
}

function pickUnits(text: string | undefined): number {
  const units = Number(text ?? '0');

  return Number.isInteger(units) && units >= 0 ? units : 0;
}

async function runHookReport(
  cliEntry: string,
  env: Env,
  payload: Readonly<Record<string, string>>,
): Promise<void> {
  const report = Bun.spawn([process.execPath, cliEntry, 'hook-report'], {
    env: { ...env },
    stdin: new TextEncoder().encode(JSON.stringify(payload)),
    stdout: 'ignore',
    stderr: 'ignore',
  });

  await report.exited;
}

function writeLines(lines: readonly string[]): void {
  process.stdout.write(lines.map((line) => `${line}\n`).join(''));
}

if (import.meta.main) {
  await runHeadlessStandIn(process.argv[2] ?? '', process.argv.slice(3), process.env);
}

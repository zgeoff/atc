import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isOneOf, readOptionalText } from '@zgeoff/std';
import { buildHeadlessStream } from './build-headless-stream.ts';
import { standInTurnFile, standInTurns } from './constants.ts';
import { pickAgentSession } from './pick-agent-session.ts';
import type { StandInTurn } from './types.ts';

type Env = Readonly<Record<string, string | undefined>>;

export interface HeadlessStandInRun {
  // The atc CLI entry, which the stand-in runs to report its session start.
  readonly cliEntry: string;
  readonly args: readonly string[];
  readonly env: Env;
  readonly prompt: string;
  readonly write: (text: string) => void;
  readonly sleep: (delayMs: number) => Promise<void>;
}

// The pause before each result, so a check can read the turn while it runs.
const RESULT_DELAY_MS = 2000;

// The pause after the first result of a `background` turn, before its background task wakes it.
const WAKE_DELAY_MS = 6000;

// The stand-in claude of `bun verify` runs this in place of its terminal loop when atc runs it with
// `-p`, for a headless turn.
export async function runHeadlessStandIn(run: HeadlessStandInRun): Promise<void> {
  const home = run.env['HOME'] ?? '';
  const session = pickAgentSession(run.args, run.env['ATC_SESSION_ID'] ?? '');
  const agentSessionID = session.agentSessionID;
  const unitsFile = join(home, `fake-claude-units-${agentSessionID}`);
  const transcript = join(home, `fake-transcript-${agentSessionID}.jsonl`);

  const turnText = await readOptionalText(join(home, standInTurnFile));
  const unitsText = await readOptionalText(unitsFile);

  const stream = buildHeadlessStream({
    turn: pickStandInTurn(turnText),
    agentSessionID,
    prompt: run.prompt,
    unitsBefore: session.isResumed ? pickUnits(unitsText) : 0,
  });

  writeFileSync(transcript, '', { flag: 'a' });

  await runHookReport(run, {
    hook_event_name: 'SessionStart',
    session_id: agentSessionID,
    transcript_path: transcript,
  });

  writeLines(run, stream.lines);

  if (stream.result !== null) {
    await run.sleep(RESULT_DELAY_MS);

    writeFileSync(unitsFile, String(stream.unitsAfterResult));
    writeLines(run, [stream.result]);
  }

  if (stream.wakeLines.length > 0) {
    await run.sleep(WAKE_DELAY_MS);

    writeFileSync(unitsFile, String(stream.unitsAfter));
    writeLines(run, stream.wakeLines);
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
  run: HeadlessStandInRun,
  payload: Readonly<Record<string, string>>,
): Promise<void> {
  const report = Bun.spawn([process.execPath, run.cliEntry, 'hook-report'], {
    env: { ...run.env },
    stdin: new TextEncoder().encode(JSON.stringify(payload)),
    stdout: 'ignore',
    stderr: 'ignore',
  });

  await report.exited;
}

function writeLines(run: HeadlessStandInRun, lines: readonly string[]): void {
  run.write(lines.map((line) => `${line}\n`).join(''));
}

// Its arguments are the atc CLI entry, then claude's own arguments.
if (import.meta.main) {
  const prompt = await Bun.stdin.text();

  await runHeadlessStandIn({
    cliEntry: process.argv[2] ?? '',
    args: process.argv.slice(3),
    env: process.env,
    prompt,
    write: (text) => {
      process.stdout.write(text);
    },
    sleep: (delayMs) => Bun.sleep(delayMs),
  });
}

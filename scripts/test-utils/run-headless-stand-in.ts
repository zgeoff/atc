import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isOneOf, readOptionalText } from '@zgeoff/std';
import { z } from 'zod';
import { standInDelaysFile, standInTurnFile, standInTurns } from '../verify/constants.ts';
import { pickAgentSession } from '../verify/pick-agent-session.ts';
import type { StandInTurn } from '../verify/types.ts';
import { buildHeadlessStream } from './build-headless-stream.ts';

type Env = Readonly<Record<string, string | undefined>>;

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
  const delaysText = await readOptionalText(join(home, standInDelaysFile));

  const delays = pickDelays(delaysText);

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
    await Bun.sleep(delays.resultMs);

    writeFileSync(unitsFile, String(stream.unitsAfterResult));
    writeLines([stream.result]);
  }

  if (stream.wakeLines.length > 0) {
    await Bun.sleep(delays.wakeMs);

    writeFileSync(unitsFile, String(stream.unitsAfter));
    writeLines(stream.wakeLines);
  }
}

// The pause before each result lets a check read the turn while it runs, and the pause after the
// first result of a `background` turn stands for its background task. A test sets both to 0.
const defaultDelays = { resultMs: 2000, wakeMs: 6000 };

const delaysSchema = z.strictObject({
  resultMs: z.int().nonnegative(),
  wakeMs: z.int().nonnegative(),
});

function pickDelays(text: string | undefined): z.infer<typeof delaysSchema> {
  if (text === undefined) {
    return defaultDelays;
  }

  const parsed = delaysSchema.safeParse(parseJSON(text));

  return parsed.success ? parsed.data : defaultDelays;
}

function parseJSON(text: string): unknown {
  try {
    const value: unknown = JSON.parse(text);

    return value;
  } catch {
    return null;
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

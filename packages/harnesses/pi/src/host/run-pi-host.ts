import { OUTPUT_SCHEMA_SCHEMA } from '@atcx/contract';
import type { Models } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { PI_THINKING_LEVELS } from '../config/constants';
import { PI_ENV, PI_TOOL_NAMES } from '../constants';
import { PI_DURABLE_VERSION } from '../storage/pi-durable-version';
import type { PiTurnInput, PiTurnLine } from '../types';
import { runPiTurn } from './run-pi-turn';

interface PiHostDependencies {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdin: string;
  readonly models: Models;
  readonly writeStdout: (line: string) => void;
  readonly writeStderr: (line: string) => void;
}

const PI_TURN_INPUT_SCHEMA: z.ZodType<PiTurnInput> = z.object({
  prompt: z.string(),
  cwd: z.string(),
  model: z.string().min(1),
  thinking: z.enum(PI_THINKING_LEVELS).nullable(),
  tools: z.array(z.enum(PI_TOOL_NAMES)),
  skills: z.array(z.string()),
  outputSchema: OUTPUT_SCHEMA_SCHEMA.nullable(),
  abortUnfinished: z.boolean(),
});

const HOST_ENV_SCHEMA = z.object({
  [PI_ENV.session]: z.string().min(1),
  [PI_ENV.turn]: z.coerce.number().int().positive(),
  [PI_ENV.token]: z.string().min(1),
  [PI_ENV.bridge]: z.string().min(1),
});

// One turn of the pi host. It returns 1, with no end printed, when the turn's store or its input
// fails, so the daemon ends the turn by the process's exit.
export async function runPiHost(dependencies: PiHostDependencies): Promise<number> {
  const env = HOST_ENV_SCHEMA.safeParse(dependencies.env);
  const input = PI_TURN_INPUT_SCHEMA.safeParse(parseJSON(dependencies.stdin));

  if (!env.success || !input.success) {
    dependencies.writeStderr(
      'atc pi-host runs one turn of a pi session for the atc daemon, which starts it.',
    );

    return 1;
  }

  try {
    await runPiTurn({
      input: input.data,
      hello: {
        kind: 'pi-storage',
        session: env.data[PI_ENV.session],
        turn: env.data[PI_ENV.turn],
        token: env.data[PI_ENV.token],
        piDurable: PI_DURABLE_VERSION,
      },
      bridgeSocket: env.data[PI_ENV.bridge],
      models: dependencies.models,
      writeLine: (line: PiTurnLine) => {
        dependencies.writeStdout(JSON.stringify(line));
      },
    });

    return 0;
  } catch (error) {
    dependencies.writeStderr(
      `the pi turn failed: ${error instanceof Error ? error.message : String(error)}`,
    );

    return 1;
  }
}

function parseJSON(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);

    return parsed;
  } catch {
    return null;
  }
}

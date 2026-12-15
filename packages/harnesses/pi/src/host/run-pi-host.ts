import { OUTPUT_SCHEMA_SCHEMA } from '@atcx/contract';
import { SESSION_ENV_NAMES } from '@atcx/contract/light';
import type { Provider } from '@earendil-works/pi-ai';
import { z } from 'zod';
import { PI_THINKING_LEVELS } from '../config/constants';
import { PI_ENV, PI_TOOL_NAMES } from '../constants';
import { PI_DURABLE_VERSION } from '../storage/pi-durable-version';
import type { PiTurnInput, PiTurnLine } from '../types';
import { buildPiModels } from './build-pi-models';
import { createToolEnvs } from './create-tool-envs';
import { pickCredentialVariable } from './pick-credential-variable';
import { runPiTurn } from './run-pi-turn';

interface PiHostDependencies {
  // The host process's own environment, which every tool command inherits. The host takes the
  // turn's token and the model's credential out of it before the turn starts.
  readonly processEnv: Record<string, string | undefined>;

  // The session's working directory, where each provider starts the host.
  readonly cwd: string;

  // The entry's apiKeyHelper output; null without a helper.
  readonly credential: string | null;
  readonly stdin: string;
  readonly providers: readonly Provider[];

  // Takes the call that stops every tool command still running, for a stop of the host.
  readonly onToolsStop: (stop: () => Promise<void>) => void;
  readonly writeStdout: (line: string) => void;
  readonly writeStderr: (line: string) => void;
}

const PI_TURN_INPUT_SCHEMA: z.ZodType<PiTurnInput> = z.object({
  prompt: z.string(),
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

  // The session bridge on the turn's host: the daemon's reporter socket, or the socket a remote
  // provider forwards to the daemon.
  [SESSION_ENV_NAMES.socket]: z.string().min(1),
});

// The variables only the host reads: the turn's token, and every variable pi-ai takes a model's
// credential from.
const HOST_ONLY_ENV = [
  PI_ENV.token,
  'ANTHROPIC_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
];

// One turn of the pi host. It returns 1, with no end printed, when the turn's store or its input
// fails, so the daemon ends the turn by the process's exit.
export async function runPiHost(dependencies: PiHostDependencies): Promise<number> {
  const env = HOST_ENV_SCHEMA.safeParse(dependencies.processEnv);
  const input = PI_TURN_INPUT_SCHEMA.safeParse(parseJSON(dependencies.stdin));

  if (!env.success || !input.success) {
    dependencies.writeStderr(
      'atc pi-host runs one turn of a pi session for the atc daemon, which starts it.',
    );

    return 1;
  }

  const credential = dependencies.credential;

  const variable =
    credential === null ? null : pickCredentialVariable(input.data.model, credential);

  const authEnv = {
    ...dependencies.processEnv,
    ...(variable === null || credential === null ? {} : { [variable]: credential }),
  };

  for (const name of HOST_ONLY_ENV) {
    Reflect.deleteProperty(dependencies.processEnv, name);
  }

  const tools = createToolEnvs();

  dependencies.onToolsStop(tools.stop);

  try {
    await runPiTurn({
      input: input.data,
      cwd: dependencies.cwd,
      hello: {
        kind: 'pi-storage',
        session: env.data[PI_ENV.session],
        turn: env.data[PI_ENV.turn],
        token: env.data[PI_ENV.token],
        piDurable: PI_DURABLE_VERSION,
      },
      bridgeSocket: env.data[SESSION_ENV_NAMES.socket],
      models: buildPiModels(dependencies.providers, authEnv),
      createEnv: tools.createEnv,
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
  } finally {
    await tools.stop();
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

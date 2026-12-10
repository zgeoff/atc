import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { z } from 'zod';
import { PI_ENV } from '../constants';
import { buildPiModels } from './build-pi-models';
import { pickCredentialVariable } from './pick-credential-variable';
import { runPiHost } from './run-pi-host';

const MODEL_LINE_SCHEMA = z.object({ model: z.string() });

// `atc pi-host`: the process the daemon starts for each turn of a pi session.
export async function startPiHost(): Promise<number> {
  const stdin = await Bun.stdin.text();

  const helper = process.env[PI_ENV.keyHelper];

  if (helper !== undefined && helper !== '') {
    const credential = await readHelperOutput(helper);

    const model = MODEL_LINE_SCHEMA.safeParse(parseJSON(stdin));
    const variable = model.success ? pickCredentialVariable(model.data.model, credential) : null;

    // The helper's output reaches this turn's process alone, and no file.
    if (variable !== null && credential !== '') {
      process.env[variable] = credential;
    }
  }

  return runPiHost({
    env: process.env,
    stdin,
    models: buildPiModels([anthropicProvider(), openaiProvider()]),
    writeStdout: (line) => {
      process.stdout.write(`${line}\n`);
    },
    writeStderr: (line) => {
      process.stderr.write(`${line}\n`);
    },
  });
}

async function readHelperOutput(helper: string): Promise<string> {
  const child = Bun.spawn(['sh', '-c', helper], { stdout: 'pipe', stderr: 'inherit' });

  const output = await new Response(child.stdout).text();

  await child.exited;

  return output.trim();
}

function parseJSON(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);

    return parsed;
  } catch {
    return null;
  }
}

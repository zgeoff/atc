import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { FauxResponseStep } from '@earendil-works/pi-ai/providers/faux';
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import { z } from 'zod';
import { PI_ENV } from '../constants';
import { buildPiModels } from '../host/build-pi-models';
import { runPiHost } from '../host/run-pi-host';

// The pi host with a scripted model in place of a provider, which a test starts as the turn's
// process. Its last argument names a file of the model's answers for each turn.

const TOOL_ARGS_SCHEMA = z.record(z.string(), z.json());

const STUB_STEP_SCHEMA = z.union([
  z.object({ text: z.string() }),
  z.object({ tool: z.string(), args: TOOL_ARGS_SCHEMA }),

  // The process exits while the model answers, as a killed host would.
  z.object({ exit: z.number() }),

  // The model never answers, so the turn runs until something stops it. The host marks the hang
  // with a file beside the script, which a test waits for.
  z.object({ hang: z.literal(true) }),
]);

const STUB_SCRIPT_SCHEMA = z.record(z.string(), z.array(STUB_STEP_SCHEMA));
const scriptPath = process.argv.at(-1) ?? '';
const script = STUB_SCRIPT_SCHEMA.parse(JSON.parse(readFileSync(scriptPath, 'utf8')));
const turn = process.env[PI_ENV.turn] ?? '';
const steps = script[turn] ?? [];
const faux = fauxProvider({ provider: 'anthropic', models: [{ id: 'claude-test' }] });

faux.setResponses(
  steps.map((step): FauxResponseStep => {
    if ('text' in step) {
      return fauxAssistantMessage(step.text);
    }

    if ('tool' in step) {
      return fauxAssistantMessage(fauxToolCall(step.tool, step.args), { stopReason: 'toolUse' });
    }

    if ('exit' in step) {
      return () => process.exit(step.exit);
    }

    return () => {
      writeFileSync(join(dirname(scriptPath), `turn-${turn}-hung`), '');

      return new Promise<AssistantMessage>(() => {});
    };
  }),
);

const code = await runPiHost({
  env: process.env,
  stdin: await Bun.stdin.text(),
  models: buildPiModels([faux.provider]),
  writeStdout: (line) => {
    process.stdout.write(`${line}\n`);
  },
  writeStderr: (line) => {
    process.stderr.write(`${line}\n`);
  },
});

process.exit(code);

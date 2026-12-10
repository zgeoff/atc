import type { JsonSchema } from '@atcx/contract';
import type { Extension, ToolExecutionResult } from '@earendil-works/pi-durable';
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable';
import { OUTCOME_TOOL_NAME } from '../constants';

// One tool whose parameters are the turn's schema, so pi validates the model's outcome before the
// tool runs, and whose call ends the run.
export function createOutcomeExtension(
  schema: JsonSchema,
  onOutcome: (outcome: unknown) => void,
): Extension {
  const recordOutcome = (outcome: unknown): Promise<ToolExecutionResult> => {
    onOutcome(outcome);

    return Promise.resolve({
      output: [{ type: 'text', text: 'The outcome is recorded.' }],
      control: { terminate: true },
    });
  };

  return defineExtension({
    name: 'atc-outcome',
    tools: [
      defineTool({
        name: OUTCOME_TOOL_NAME,
        description:
          "Reports the task's outcome in the shape the task asks for, and ends the task. Call it once, as the last step.",
        parameters: schema,
        execute: recordOutcome,
      }),
    ],
    sections: [
      section(
        'atc-outcome',
        () =>
          `When the task is done, end it by calling ${OUTCOME_TOOL_NAME} with its outcome. A task that ends without that call fails.`,
      ),
    ],
  });
}

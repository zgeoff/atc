import type { JsonSchema } from '@atcx/contract';
import type { Extension, ToolExecutionApi, ToolExecutionResult } from '@earendil-works/pi-durable';
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable';
import { OUTCOME_TOOL_NAME } from '../constants';

// One tool whose parameters are the turn's schema, so pi validates the model's outcome before the
// tool runs, and whose call ends the run. onOutcome gets the tool call's id with the outcome, so the
// host takes only an outcome its own submission's run reported.
export function createOutcomeExtension(
  schema: JsonSchema,
  onOutcome: (callID: string, outcome: unknown) => void,
): Extension {
  const recordOutcome = (outcome: unknown, api: ToolExecutionApi): Promise<ToolExecutionResult> => {
    onOutcome(api.callId, outcome);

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

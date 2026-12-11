// The coding tools a pi turn can enable, by their names in pi-durable.
export const PI_TOOL_NAMES = ['read', 'write', 'edit', 'bash'] as const;
export const PI_HOST_COMMAND = 'pi-host';

export const PI_ENV = {
  session: 'ATC_PI_SESSION',
  turn: 'ATC_PI_TURN',
  token: 'ATC_PI_TOKEN',

  // The entry's apiKeyHelper, which the host runs only on the local target, the daemon's own
  // machine, where the helper's command is; a remote turn takes its broker's credential.
  keyHelper: 'ATC_PI_KEY_HELPER',
} as const;

// The tool the outcome extension adds for a turn with an outputSchema.
export const OUTCOME_TOOL_NAME = 'report_outcome';

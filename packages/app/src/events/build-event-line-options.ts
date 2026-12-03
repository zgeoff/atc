import type { EventLineOptions } from './types';

interface EventLineTerminal {
  readonly isTTY: boolean | undefined;
  readonly columns: number | undefined;
  readonly noColor: boolean;
}

export function buildEventLineOptions(terminal: EventLineTerminal): EventLineOptions {
  if (terminal.isTTY !== true || terminal.noColor) {
    return { color: false };
  }

  return {
    color: true,
    ...(terminal.columns === undefined ? {} : { width: terminal.columns }),
  };
}

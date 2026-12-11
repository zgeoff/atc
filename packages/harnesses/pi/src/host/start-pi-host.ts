import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai';
import { runPiHostProcess } from './run-pi-host-process';

// `atc pi-host`: the process the daemon starts for each turn of a pi session.
export function startPiHost(): Promise<number> {
  return runPiHostProcess([anthropicProvider(), openaiProvider()]);
}

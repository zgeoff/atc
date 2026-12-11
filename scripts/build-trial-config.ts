import { isRecord } from '@zgeoff/std';

// A trial build speaks the protocol of its own commit, so it drops the remote daemons, which run an
// installed release, and keeps everything else, such as the keybindings and the sources.
export function buildTrialConfig(text: string): string {
  const parsed: unknown = JSON.parse(text);

  if (!isRecord(parsed)) {
    throw new Error('the config file holds no JSON object');
  }

  const { daemons: _, ...rest } = parsed;

  return `${JSON.stringify(rest, null, 2)}\n`;
}

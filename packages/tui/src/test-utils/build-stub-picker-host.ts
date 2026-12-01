import type { DroppedAnswer } from '../picker/picker-flow';

export function buildStubPickerHost() {
  const counts = { renders: 0, exits: 0, attached: 0, drops: 0 };
  const dropped: DroppedAnswer[] = [];
  const logged: string[] = [];

  return {
    counts,
    dropped,
    logged,
    countReactions: (): number =>
      counts.renders + counts.exits + counts.attached + counts.drops + logged.length,
    scheduleStatus: (): void => {
      counts.renders += 1;
    },
    showBase: (): void => {
      counts.exits += 1;
    },
    attach: (): Promise<void> => {
      counts.attached += 1;

      return Promise.resolve();
    },
    onDropAnswer: (kind: DroppedAnswer): void => {
      counts.drops += 1;

      dropped.push(kind);
    },
    log: (line: string): void => {
      logged.push(line);
    },
  };
}

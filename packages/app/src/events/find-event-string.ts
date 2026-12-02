import type { EventRecord } from './types';

export function findEventString(record: EventRecord, key: string): string | undefined {
  const value = record[key];

  return typeof value === 'string' ? value : undefined;
}

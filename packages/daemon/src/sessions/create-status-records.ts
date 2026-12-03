import type { StatusRecord } from './types';

const MAX_RECORDS = 256;

export interface StatusRecords {
  // Replaces the record with the same id, whole. Past the limit, the record updated longest ago
  // goes.
  readonly set: (record: StatusRecord) => void;

  // Removes the record with this id and the records under it. An empty id removes every record.
  readonly clear: (id: string) => void;

  // A full reset ends every record.
  readonly reset: () => void;

  // The agent's process ended: a record that still works or waits cannot be true, and a finished
  // or failed one stays.
  readonly dropUnfinished: () => void;

  // The record of the agent itself, the one with no id.
  readonly findRoot: () => StatusRecord | null;

  readonly collectChildren: () => StatusRecord[];
}

export function createStatusRecords(): StatusRecords {
  // A Map iterates in insertion order, and a set deletes first, so the first key is the record
  // updated longest ago.
  const records = new Map<string, StatusRecord>();

  return {
    set: (record) => {
      records.delete(record.id);
      records.set(record.id, record);

      if (records.size > MAX_RECORDS) {
        const oldest = records.keys().next();

        if (oldest.done !== true) {
          records.delete(oldest.value);
        }
      }
    },

    clear: (id) => {
      if (id === '') {
        records.clear();

        return;
      }

      for (const key of records.keys()) {
        if (key === id || key.startsWith(`${id}/`)) {
          records.delete(key);
        }
      }
    },

    reset: () => {
      records.clear();
    },

    dropUnfinished: () => {
      for (const [key, record] of records) {
        if (record.state === 'working' || record.state === 'blocked') {
          records.delete(key);
        }
      }
    },

    findRoot: () => records.get('') ?? null,

    collectChildren: () => [...records.values()].filter((record) => record.id !== ''),
  };
}

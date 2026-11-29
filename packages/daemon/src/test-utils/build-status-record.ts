import type { StatusRecord } from '../sessions/types';

export function buildStatusRecord(overrides: Partial<StatusRecord> = {}): StatusRecord {
  return {
    state: 'working',
    id: '',
    kind: null,
    progress: null,
    app: null,
    title: null,
    message: null,
    ...overrides,
  };
}

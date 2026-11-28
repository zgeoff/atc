import type { FleetRecord } from '../status-reports/build-fleet-records';

export function buildMockFleetRecord(id: string, message = 'm'): FleetRecord {
  return { id, state: 'working', kind: null, progress: null, title: null, message };
}

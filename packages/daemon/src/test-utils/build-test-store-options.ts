import { dirname } from 'node:path';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import type { DaemonOptions } from '../types';

export function buildTestStoreOptions(
  dbPath: string,
): Pick<DaemonOptions, 'stateDir' | 'openStore'> {
  return { stateDir: dirname(dbPath), openStore: () => openTestStateStore(dbPath) };
}

import type { FleetEntry } from '@atc/store';
import { openTestStateStore } from '@atc/store/test-utils/open-test-state-store';
import { REQUEST_PARAM_SCHEMAS } from '@atcx/contract';
import { buildPayloadHash } from '../transport/build-payload-hash';

export interface InterruptedKeyedSpawnSeedDeps {
  readonly dbPath: string;
}

export interface InterruptedKeyedSpawn {
  readonly params: Readonly<Record<string, unknown>>;
  readonly key: string;
  readonly effectRef: string;
  readonly fleet?: readonly FleetEntry[];
}

export async function seedInterruptedKeyedSpawn(
  deps: InterruptedKeyedSpawnSeedDeps,
  input: InterruptedKeyedSpawn,
): Promise<void> {
  const store = await openTestStateStore(deps.dbPath);

  try {
    await store.claimIdempotencyKey({
      principal: 'local',
      operation: 'session.spawn',
      key: input.key,
      payloadHash: buildPayloadHash(REQUEST_PARAM_SCHEMAS['session.spawn'].parse(input.params)),
      effectRef: input.effectRef,
      at: Date.now(),
    });

    if (input.fleet !== undefined) {
      await store.writeFleet(input.fleet);
    }
  } finally {
    await store.stop();
  }
}

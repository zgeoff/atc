import { isRecord } from '@atc/core';
import type { DaemonAnswer } from '@atc/protocol';
import type { IdempotencyRecord, StateStore } from '@atc/store';
import { SPAWN_ANSWER_SCHEMA } from '@atcx/contract';
import type { SessionDescriptor } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { buildGrantFromFleetEntry } from '../auth/build-grant-from-fleet-entry';
import type { TargetAccess } from '../auth/build-target-access-from-grants';
import { buildTargetForbiddenError } from '../auth/build-target-forbidden-error';
import { isTreeInReach } from '../auth/is-tree-in-reach';
import type { SessionManager } from './create-session-manager';

interface SpawnReplayDeps {
  readonly manager: Pick<SessionManager, 'sessions' | 'collectDescriptors'>;
  readonly store: Pick<StateStore, 'loadFleet' | 'readTurn'>;
}

export interface SpawnReplay {
  readonly loadReplay: (
    record: IdempotencyRecord,
    access: TargetAccess | null,
  ) => Promise<DaemonAnswer<'session.spawn'>>;
}

export function createSpawnReplay(deps: SpawnReplayDeps): SpawnReplay {
  const manager = deps.manager;
  const store = deps.store;

  // A spawn's prompt is its session's first turn. A headless spawn stores it before the spawn's
  // answer, and a later revive into a terminal keeps it.
  const readSpawnTurn = async (
    listed: SessionDescriptor | undefined,
  ): Promise<number | undefined> => {
    if (listed === undefined) {
      return undefined;
    }

    const first = await store.readTurn(listed.id, 1);

    return first === null ? undefined : first.number;
  };

  // A key that start-up reconciliation completed has no stored answer, and
  // its session lists only once the fleet is restored.
  const loadAnswer = async (record: IdempotencyRecord): Promise<DaemonAnswer<'session.spawn'>> => {
    const listed = manager
      .collectDescriptors()
      .find((descriptor) => descriptor.id === record.effectRef);

    const result: unknown = record.result === null ? null : JSON.parse(record.result);
    const stored = SPAWN_ANSWER_SCHEMA.safeParse(result);
    const turn = stored.success ? stored.data.turn : await readSpawnTurn(listed);

    if (listed !== undefined) {
      return turn === undefined ? { session: listed } : { session: listed, turn };
    }

    if (stored.success) {
      return stored.data;
    }

    throw new AtcError(
      'no_such_session',
      `the spawn under idempotency key '${record.key}' created session '${record.effectRef}', which is not listed; restore the fleet to list it`,
      { effectRef: record.effectRef },
    );
  };

  const requireLiveTreeInReach = (record: IdempotencyRecord, access: TargetAccess): void => {
    const bound = record.effectTarget;

    if (bound === null) {
      throw buildTargetForbiddenError(getReplayTarget(record));
    }

    const sessions = manager.sessions;
    const session = sessions.find((x) => x.id === record.effectRef);

    if (
      !access.canUse(bound) ||
      (session !== undefined && !isTreeInReach(sessions, session.id, access))
    ) {
      throw buildTargetForbiddenError(bound.target);
    }
  };

  const requireStoredTreeInReach = async (
    record: IdempotencyRecord,
    access: TargetAccess,
  ): Promise<void> => {
    if (manager.sessions.some((x) => x.id === record.effectRef)) {
      return;
    }

    const fleet = await store.loadFleet();

    const members = fleet.map((entry) => {
      const grant = buildGrantFromFleetEntry(entry);

      return {
        id: entry.sessionID,
        parent: entry.parent ?? null,
        target: grant.target,
        targetIdentity: grant.targetIdentity,
      };
    });

    const own = members.find((member) => member.id === record.effectRef);

    if (own !== undefined && !isTreeInReach(members, own.id, access)) {
      throw buildTargetForbiddenError(record.effectTarget?.target ?? getReplayTarget(record));
    }
  };

  return {
    loadReplay: async (record, access) => {
      if (access === null) {
        return loadAnswer(record);
      }

      requireLiveTreeInReach(record, access);

      await requireStoredTreeInReach(record, access);

      requireLiveTreeInReach(record, access);

      return loadAnswer(record);
    },
  };
}

function getReplayTarget(record: IdempotencyRecord): string {
  const stored: unknown = record.result === null ? null : JSON.parse(record.result);
  const session = isRecord(stored) ? stored['session'] : null;
  const locator = isRecord(session) ? session['locator'] : null;

  return isRecord(locator) && typeof locator['targetID'] === 'string'
    ? locator['targetID']
    : 'unknown';
}

import type { AgentID } from '@atc/core';
import { isRecord, toAgentID } from '@atc/core';
import { isSessionOpen } from '@atc/protocol';
import type { SessionState, SessionViewState } from '@atc/protocol';
import { z } from 'zod';
import { toSessionPlace } from '../places/to-session-place';
import type { SessionPlace } from '../places/types';
import type { DaemonName } from './session-key';

export type WaitKind = 'permission' | 'question' | 'auth';

// A record the session's agent reported under its own, as the descriptor carries it.
export interface MirrorStatusRecord {
  readonly id: string;
  readonly state: 'idle' | 'working' | 'blocked' | 'done' | 'error';
  readonly kind: WaitKind | null;
  readonly progress: number | null;
  readonly title: string | null;
  readonly message: string | null;
}

export type HarnessLifecycle = 'running' | 'suspended' | 'exited';

export interface MirrorSession {
  readonly daemon: DaemonName;
  id: string;
  name: string;
  cwd: string;
  pinned: boolean;
  lastAttachedAt: number;
  repoRoot: string;
  state: SessionViewState;

  // what a blocked session waits for; null in every other state, and when the cause is unknown
  kind: WaitKind | null;
  progress: number | null;
  lastMsg: string;
  statusRecords: readonly MirrorStatusRecord[];
  createdAt: number;
  mode: 'pty' | 'headless';
  alive: boolean;
  resumable: boolean;
  canEject: boolean;

  // null: the daemon runs an older atc that does not send it
  canDestroyHost: boolean | null;
  agent: AgentID;
  parent: string | null;

  target: string;
  place: SessionPlace;

  model: string | null;

  harness: HarnessLifecycle;

  // true while the session's machine is asleep
  hostAsleep: boolean;

  // when this TUI saw the session enter its current state; null when it was in that state at the
  // TUI's first listing
  stateSince: number | null;
}

const REQUIRED_MIRROR_FIELDS_SCHEMA = z.looseObject({
  id: z.string(),
  name: z.string(),
  cwd: z.string(),
  state: z.string(),
  lastMsg: z.string(),
  createdAt: z.number(),
  alive: z.boolean(),
});

export function toMirrorSession(value: unknown, daemon: DaemonName): MirrorSession | null {
  const parsed = REQUIRED_MIRROR_FIELDS_SCHEMA.safeParse(value);

  if (!parsed.success) {
    return null;
  }

  const record = parsed.data;
  const target = getTargetID(record['locator']);

  return {
    daemon,
    id: record.id,
    name: record.name,
    cwd: record.cwd,
    pinned: record['pinned'] === true,
    lastAttachedAt:
      typeof record['lastAttachedAt'] === 'number' ? record['lastAttachedAt'] : record.createdAt,
    repoRoot: typeof record['repoRoot'] === 'string' ? record['repoRoot'] : record.cwd,
    state: parseSessionState(record.state),
    kind: parseWaitKind(record['kind']),
    progress: typeof record['progress'] === 'number' ? record['progress'] : null,
    lastMsg: record.lastMsg,
    statusRecords: parseStatusRecords(record['statusRecords']),
    createdAt: record.createdAt,
    mode: record['mode'] === 'headless' ? 'headless' : 'pty',

    // The mirror's alive means the session takes prompts, which a headless one does between turns.
    alive: isSessionOpen({
      alive: record.alive,
      mode: typeof record['mode'] === 'string' ? record['mode'] : undefined,
      state: record.state,
    }),
    resumable: typeof record['agentSessionID'] === 'string',
    canEject: record['canEject'] === true,
    canDestroyHost: typeof record['canDestroyHost'] === 'boolean' ? record['canDestroyHost'] : null,
    agent: toAgentID(record['agent']),
    parent: typeof record['parent'] === 'string' ? record['parent'] : null,
    target,
    place: toSessionPlace(record['place'], daemon, target),
    model: typeof record['model'] === 'string' ? record['model'] : null,
    harness: parseHarnessLifecycle(record['lifecycle'], record.alive),
    hostAsleep: isHostAsleep(record['lifecycle']),
    stateSince: null,
  };
}

function getTargetID(locator: unknown): string {
  if (isRecord(locator) && typeof locator['targetID'] === 'string') {
    return locator['targetID'];
  }

  return 'local';
}

const SESSION_STATES: readonly SessionState[] = [
  'idle',
  'working',
  'blocked',
  'done',
  'error',
  'exited',
];

// A state that a newer daemon adds shows as unknown.
function parseSessionState(state: string): SessionViewState {
  return SESSION_STATES.find((known) => known === state) ?? 'unknown';
}

function parseWaitKind(kind: unknown): WaitKind | null {
  return kind === 'permission' || kind === 'question' || kind === 'auth' ? kind : null;
}

const REPORTED_STATES: readonly MirrorStatusRecord['state'][] = [
  'idle',
  'working',
  'blocked',
  'done',
  'error',
];

function parseStatusRecords(value: unknown): MirrorStatusRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const records: MirrorStatusRecord[] = [];
  const entries: unknown[] = value;

  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry['id'] !== 'string') {
      continue;
    }

    const state = REPORTED_STATES.find((known) => known === entry['state']);

    if (state !== undefined) {
      records.push({
        id: entry['id'],
        state,
        kind: parseWaitKind(entry['kind']),
        progress: typeof entry['progress'] === 'number' ? entry['progress'] : null,
        title: typeof entry['title'] === 'string' ? entry['title'] : null,
        message: typeof entry['message'] === 'string' ? entry['message'] : null,
      });
    }
  }

  return records;
}

function parseHarnessLifecycle(lifecycle: unknown, alive: boolean): HarnessLifecycle {
  if (isRecord(lifecycle)) {
    const harness = lifecycle['harness'];

    if (harness === 'running' || harness === 'suspended' || harness === 'exited') {
      return harness;
    }
  }

  return alive ? 'running' : 'exited';
}

function isHostAsleep(lifecycle: unknown): boolean {
  return isRecord(lifecycle) && lifecycle['vm'] === 'asleep';
}

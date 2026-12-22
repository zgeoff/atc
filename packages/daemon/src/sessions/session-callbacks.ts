import type { AgentAdapter, HarnessRelay, SpawnOptions, SpawnPlan } from '@atc/plugin-api';
import type { SessionID } from '@atcx/contract';
import type { BackgroundWork, Clock } from '@zgeoff/std';
import type { RuntimeAuthBinder } from '../auth/create-runtime-auth-binder';
import type { BridgeBinding } from '../auth/is-binding-current';
import type { PublishedRecords } from './create-published-records';
import type { Session } from './session';
import type { SessionEventKind } from './session-event-kind';

export interface MessageBridgeLaunch {
  readonly adapter: AgentAdapter;
  readonly session: SessionID;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly withheldEnv: readonly string[];
  readonly options: SpawnOptions;
}

export interface SessionCallbacks {
  readonly onOutput: (session: Session, data: string) => void;
  readonly onChange: () => void;

  readonly onBoot: (session: Session, cols: number, rows: number) => void;

  readonly onRelay: (binding: BridgeBinding, relay: HarnessRelay) => void;
  readonly onEvent: (kind: SessionEventKind, session: Session) => void;

  // A host that lost the connection or went to sleep may still run the process, so neither
  // counts as an ended process.
  readonly onProcessEnded: (session: Session) => void;

  readonly startMessageBridge: (launch: MessageBridgeLaunch) => Promise<SpawnPlan | null>;

  readonly stopMessageBridge: (session: SessionID) => Promise<void>;

  readonly log: (line: string) => void;

  readonly background: Pick<BackgroundWork, 'run'>;

  readonly now: () => number;

  readonly getClock: () => Pick<Clock, 'now' | 'schedule'>;

  readonly getReporterSocketPath: () => string;

  readonly findAuthBinder: () => RuntimeAuthBinder | null;

  readonly findRecords: () => PublishedRecords | null;
}

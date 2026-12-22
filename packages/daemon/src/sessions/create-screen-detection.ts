import type { SessionID } from '@atcx/contract';
import type { Clock } from '@zgeoff/std';
import type { SessionManager } from './create-session-manager';
import type { SessionRuntime } from './create-session-runtime';

const DETECT_QUIET_MS = 300;
const NEEDS_INPUT_MESSAGE = 'waiting at a prompt';

interface ScreenDetectionDeps {
  readonly manager: Pick<
    SessionManager,
    'hasScreenDetector' | 'background' | 'sessions' | 'findSessionAdapter' | 'updateAttention'
  >;
  readonly clock: Pick<Clock, 'now' | 'schedule'>;
  readonly findRuntime: (sessionID: SessionID) => SessionRuntime | undefined;

  readonly recordNeedsInput: (sessionID: SessionID, message: string) => Promise<boolean>;

  readonly reapplyStatus: (sessionID: SessionID) => void;

  readonly onDetectSkipped?: ((sessionID: SessionID) => void) | undefined;
}

interface ScreenDetectorTiming {
  readonly untilAgentStart: boolean;
}

export interface ScreenDetection {
  readonly scheduleDetect: (sessionID: SessionID) => void;
  readonly applyAgentStart: (sessionID: SessionID) => void;
}

export function createScreenDetection(deps: ScreenDetectionDeps): ScreenDetection {
  const manager = deps.manager;
  const clock = deps.clock;
  const findRuntime = deps.findRuntime;
  const recordNeedsInput = deps.recordNeedsInput;
  const reapplyStatus = deps.reapplyStatus;
  const onDetectSkipped = deps.onDetectSkipped;

  const findDetector = (sessionID: SessionID) => {
    const session = manager.sessions.find((x) => x.id === sessionID);

    return session === undefined
      ? null
      : (manager.findSessionAdapter(session)?.screenDetector ?? null);
  };

  // The agent's own reports replace the screen guesses. Before the agent starts, the screen
  // keeps reading for start-up dialogs, which no report shows.
  const isScreenSilent = (
    sessionID: SessionID,
    detector: ScreenDetectorTiming,
    runtime: SessionRuntime,
  ): boolean => {
    if (detector.untilAgentStart) {
      return runtime.startedAt !== null;
    }

    return manager.sessions.find((x) => x.id === sessionID)?.isStatusReporting === true;
  };

  const applyScreenJudgment = async (sessionID: SessionID): Promise<void> => {
    const detector = findDetector(sessionID);
    const runtime = findRuntime(sessionID);
    const model = runtime?.screen ?? null;

    if (detector === null || runtime === undefined || model === null) {
      return;
    }

    const screen = await model.captureText();

    if (isScreenSilent(sessionID, detector, runtime)) {
      return;
    }

    const judgment = detector.detectAttention(screen.text);

    if (judgment === 'blocked') {
      const before = manager.sessions.find((x) => x.id === sessionID);
      const doneMsg = before?.state === 'done' ? before.lastMsg : null;
      const isFlagged = manager.updateAttention(sessionID, 'blocked', NEEDS_INPUT_MESSAGE);

      if (isFlagged) {
        runtime.needsYouFromScreen = true;
        runtime.doneMsgUnderScreen = doneMsg;
      }

      const isStillBlocked = manager.sessions.find((x) => x.id === sessionID)?.state === 'blocked';

      if (isFlagged || (runtime.needsInputUnrecorded && isStillBlocked)) {
        runtime.needsInputUnrecorded = false;

        if (!(await recordNeedsInput(sessionID, NEEDS_INPUT_MESSAGE))) {
          runtime.needsInputUnrecorded = true;
        }
      }
    }

    if (judgment === 'working' && updateLoweredAttention(sessionID, runtime, 'working')) {
      runtime.needsInputUnrecorded = false;
    }
  };

  const updateLoweredAttention = (
    sessionID: SessionID,
    runtime: SessionRuntime,
    message: string,
  ): boolean => {
    // A session that reports takes its state from its root record once the dialog is gone.
    if (runtime.statusRecords.findRoot() !== null) {
      runtime.needsYouFromScreen = false;
      runtime.doneMsgUnderScreen = null;

      reapplyStatus(sessionID);

      return true;
    }

    const isLowered =
      runtime.doneMsgUnderScreen === null
        ? manager.updateAttention(sessionID, 'working', message)
        : manager.updateAttention(sessionID, 'done', runtime.doneMsgUnderScreen);

    runtime.needsYouFromScreen = false;
    runtime.doneMsgUnderScreen = null;

    return isLowered;
  };

  return {
    scheduleDetect: (sessionID) => {
      if (!manager.hasScreenDetector) {
        onDetectSkipped?.(sessionID);

        return;
      }

      const detector = findDetector(sessionID);
      const runtime = findRuntime(sessionID);

      if (detector === null) {
        onDetectSkipped?.(sessionID);
      }

      if (detector === null || runtime === undefined) {
        return;
      }

      if (isScreenSilent(sessionID, detector, runtime)) {
        return;
      }

      runtime.cancelDetect?.();

      runtime.cancelDetect = clock.schedule(() => {
        runtime.cancelDetect = undefined;

        manager.background.run('screen-judgment event=failed', () =>
          applyScreenJudgment(sessionID),
        );
      }, DETECT_QUIET_MS);
    },

    applyAgentStart: (sessionID) => {
      const runtime = findRuntime(sessionID);

      if (findDetector(sessionID)?.untilAgentStart !== true || runtime === undefined) {
        return;
      }

      runtime.cancelDetect?.();
      runtime.cancelDetect = undefined;
      runtime.needsInputUnrecorded = false;

      if (runtime.needsYouFromScreen) {
        updateLoweredAttention(sessionID, runtime, 'started');
      }
    },
  };
}

import { match } from 'ts-pattern';
import { KEY, isShiftTab, planTextEdit, readTextField } from '../terminal/key';
import type { TextEdit } from '../terminal/key';
import { applyConfirmCancel, applyConfirmSubmit } from './apply-confirm-submit';
import { applyAgentCancel, applyDaemonCancel, applyDaemonSubmit } from './apply-daemon-submit';
import {
  applyListCancel,
  applyListInput,
  applyListSubmit,
  applyListTab,
  applyNextSource,
} from './apply-list-submit';
import { applyNameCancel, applyNameSubmit } from './apply-name-submit';
import { applyPromptCancel, applyPromptSubmit } from './apply-prompt-submit';
import { applyRefCancel, applyRefSubmit } from './apply-ref-submit';
import { applySpawnedKey } from './apply-spawned-key';
import { applyTargetCancel, applyTargetSubmit } from './apply-target-submit';
import { applyAgentSubmit } from './open-agent-menu';
import { quitFlow, refreshListings, renderFlow } from './open-list';
import type { PickerFlow } from './picker-flow';

export function applyPickerKey(flow: PickerFlow, buf: Buffer) {
  const ctx = flow.ctx;
  const deps = flow.deps;

  ctx.refusal = null;

  if (ctx.step === 'spawned') {
    applySpawnedKey(flow, buf);

    return;
  }

  const edit = planTextEdit(buf, readTextField(ctx.input, ctx.caret), {
    isLeaderKey: deps.isLeaderKey,
    moves:
      ctx.step === 'daemon' ||
      ctx.step === 'agent' ||
      ctx.step === 'list' ||
      ctx.step === 'ref' ||
      ctx.step === 'target',
  });

  if (ctx.pending !== null) {
    if (edit.kind === 'cancel') {
      applyPendingCancel(flow);
    } else if (edit.kind === 'leader') {
      quitFlow(flow);
    }

    return;
  }

  if (
    ctx.step === 'agent' &&
    ctx.agentStepWait !== null &&
    edit.kind !== 'cancel' &&
    edit.kind !== 'leader'
  ) {
    return;
  }

  if (buf.length === 1 && buf[0] === KEY.tab) {
    if (ctx.step === 'list') {
      applyListTab(flow);
    }

    return;
  }

  if (isShiftTab(buf)) {
    if (!ctx.resume && ctx.step === 'list') {
      applyNextSource(flow);
    }

    return;
  }

  if (ctx.step === 'list' && edit.kind !== 'leader' && buf.length === 1 && buf[0] === KEY.ctrlR) {
    refreshListings(flow);

    return;
  }

  applyEdit(flow, edit);
}

// A spawn goes on on the daemon, which lists the session once it starts, so
// the flow leaves rather than offer to spawn it again.
function applyPendingCancel(flow: PickerFlow) {
  const cancelled = flow.ctx.pending;

  flow.ctx.pending = null;

  flow.effects.push({ kind: 'cancel-request' });

  if (cancelled?.kind === 'spawn') {
    quitFlow(flow);

    return;
  }

  flow.ctx.refusal = 'cancelled · esc back';

  renderFlow(flow, true);
}

function applyEdit(flow: PickerFlow, edit: TextEdit) {
  const ctx = flow.ctx;

  match(edit)
    .with({ kind: 'none' }, () => {})
    .with({ kind: 'cancel' }, () => {
      applyCancel(flow);
    })
    .with({ kind: 'leader' }, () => {
      quitFlow(flow);
    })
    .with({ kind: 'submit' }, (submit) => {
      ctx.input = submit.value;

      applySubmit(flow);
    })
    .with({ kind: 'move' }, (move) => {
      ctx.selected = move.delta === 1 ? ctx.selected + 1 : Math.max(0, ctx.selected - 1);

      renderFlow(flow);
    })
    .with({ kind: 'input' }, (input) => {
      applyInput(flow, input.value, input.caret);
    })
    .exhaustive();
}

function applyCancel(flow: PickerFlow) {
  const ctx = flow.ctx;

  match(ctx.step)
    .with('daemon', () => {
      applyDaemonCancel(flow);
    })
    .with('agent', () => {
      applyAgentCancel(flow);
    })
    .with('list', () => {
      applyListCancel(flow);
    })
    .with('ref', () => {
      applyRefCancel(flow);
    })
    .with('target', () => {
      ctx.input = '';

      applyTargetCancel(flow);
    })
    .with('confirm', () => {
      ctx.input = '';

      applyConfirmCancel(flow);
    })
    .with('name', () => {
      ctx.input = '';

      applyNameCancel(flow);
    })
    .with('prompt', 'spawned', () => {
      applyPromptCancel(flow);
    })
    .exhaustive();
}

function applySubmit(flow: PickerFlow) {
  match(flow.ctx.step)
    .with('daemon', () => {
      applyDaemonSubmit(flow);
    })
    .with('agent', () => {
      applyAgentSubmit(flow);
    })
    .with('list', () => {
      applyListSubmit(flow);
    })
    .with('ref', () => {
      applyRefSubmit(flow);
    })
    .with('target', () => {
      applyTargetSubmit(flow);
    })
    .with('confirm', () => {
      applyConfirmSubmit(flow);
    })
    .with('name', () => {
      applyNameSubmit(flow);
    })
    .with('prompt', 'spawned', () => {
      applyPromptSubmit(flow);
    })
    .exhaustive();
}

function applyInput(flow: PickerFlow, value: string, caret: number) {
  const ctx = flow.ctx;

  if (ctx.step === 'target') {
    flow.effects.push({ kind: 'log', line: 'ignored text on the target step' });

    return;
  }

  ctx.caret = { input: value, at: caret };

  // A caret move keeps the text, so the list keeps its filter and its selection.
  if (value === ctx.input) {
    renderFlow(flow);

    return;
  }

  ctx.input = value;

  if (ctx.step === 'list') {
    applyListInput(flow, value);
  } else {
    renderFlow(flow);
  }
}

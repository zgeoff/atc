import { isPathInput } from '@atc/core';
import { match } from 'ts-pattern';
import { getPickerInputWidth } from '../terminal/draw-picker';
import { KEY, buildTextField, planTextEdit } from '../terminal/key';
import type { TextEdit, TextField } from '../terminal/key';
import { splitKeys } from '../terminal/split-keys';
import { applyConfirmCancel, applyConfirmSubmit } from './apply-confirm-submit';
import { applyAgentCancel, applyDaemonCancel, applyDaemonSubmit } from './apply-daemon-submit';
import {
  applyListCancel,
  applyListInput,
  applyListSubmit,
  applyListTab,
} from './apply-list-submit';
import { applyNameCancel, applyNameSubmit } from './apply-name-submit';
import { applyPromptCancel, applyPromptSubmit } from './apply-prompt-submit';
import { applyRefCancel, applyRefSubmit } from './apply-ref-submit';
import { applySpawnedKey } from './apply-spawned-key';
import { applyTargetCancel, applyTargetSubmit } from './apply-target-submit';
import { collectListItems, collectShownList } from './collect-list-items';
import { applyAgentSubmit } from './open-agent-menu';
import { quitFlow, refreshListings, renderFlow } from './open-list';
import type { PickerFlow } from './picker-flow';

// Keys typed fast arrive as one chunk. A tab inside it still completes, after the keys before it
// and before the keys after it.
export function applyPickerKey(flow: PickerFlow, buf: Buffer) {
  let run: Buffer[] = [];

  for (const key of splitKeys(buf)) {
    if (!isTab(key)) {
      run.push(key);
      continue;
    }

    if (run.length > 0) {
      applyPickerChunk(flow, Buffer.concat(run));

      run = [];
    }

    applyPickerChunk(flow, key);
  }

  if (run.length > 0) {
    applyPickerChunk(flow, Buffer.concat(run));
  }
}

function isTab(buf: Buffer): boolean {
  return buf.length === 1 && buf[0] === KEY.tab;
}

function applyPickerChunk(flow: PickerFlow, buf: Buffer) {
  const ctx = flow.ctx;
  const deps = flow.deps;
  const priorRefusal = ctx.refusal;

  ctx.refusal = null;

  if (ctx.step === 'spawned') {
    applySpawnedKey(flow, buf);

    return;
  }

  const edit = planTextEdit(buf, ctx.input, {
    isLeaderKey: deps.isLeaderKey,
    moves:
      ctx.step === 'daemon' ||
      ctx.step === 'agent' ||
      ctx.step === 'list' ||
      ctx.step === 'ref' ||
      ctx.step === 'target',
    width: getPickerInputWidth(),
  });

  // A key that changes nothing leaves a failure message on screen.
  if (edit.kind === 'none' && !isTab(buf)) {
    ctx.refusal = priorRefusal;
  }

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

  if (isTab(buf)) {
    if (ctx.step !== 'list' || !applyListTab(flow)) {
      ctx.refusal = priorRefusal;
    }

    return;
  }

  if (ctx.step === 'list' && edit.kind !== 'leader' && buf.length === 1 && buf[0] === KEY.ctrlR) {
    ctx.refusal = null;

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
      ctx.input = buildTextField(submit.value);

      applySubmit(flow);
    })
    .with({ kind: 'move' }, (move) => {
      ctx.selected = move.delta === 1 ? ctx.selected + 1 : Math.max(0, ctx.selected - 1);

      renderFlow(flow);
    })
    .with({ kind: 'input' }, (input) => {
      applyInput(flow, { value: input.value, caret: input.caret, scroll: input.scroll });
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
      ctx.input = buildTextField('');

      applyTargetCancel(flow);
    })
    .with('confirm', () => {
      ctx.input = buildTextField('');

      applyConfirmCancel(flow);
    })
    .with('name', () => {
      ctx.input = buildTextField('');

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

function applyInput(flow: PickerFlow, field: TextField) {
  const ctx = flow.ctx;
  const value = field.value;

  if (ctx.step === 'target') {
    flow.effects.push({ kind: 'log', line: 'ignored text on the target step' });

    return;
  }

  const textChanged = value !== ctx.input.value;

  const held =
    textChanged && ctx.step === 'list' && isPathInput(value)
      ? collectShownList(ctx, collectListItems(ctx))
      : { rows: [], selected: -1 };

  ctx.input = field;

  // A caret move keeps the text, so the list keeps its filter and its selection.
  if (!textChanged) {
    renderFlow(flow);

    return;
  }

  if (ctx.step === 'list') {
    applyListInput(flow, value, held, 'after-pause');
  } else {
    renderFlow(flow);
  }
}

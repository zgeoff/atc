import { isPathInput } from '@atc/core';
import { match } from 'ts-pattern';
import { getPickerInputWidth } from '../terminal/draw-picker';
import { KEY, buildTextField, planTextEdit, splitVimKeys, toTextField } from '../terminal/key';
import type { TextEdit } from '../terminal/key';
import { PICKER_HALF_WINDOW_ROWS } from '../terminal/picker-window-rows';
import { splitKeys } from '../terminal/split-keys';
import type { TextField } from '../terminal/text-field';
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
import { collectListItems, collectShownList, getSelectedIndex } from './collect-list-items';
import { applyAgentSubmit } from './open-agent-menu';
import { quitFlow, refreshListings, renderFlow } from './open-list';
import type { PickerContext, PickerFlow } from './picker-flow';

// Keys typed fast arrive as one chunk, and a tab inside it completes between its neighbours. Under
// the vim keymap only characters typed in insert mode share a run, since any other key can move
// the selection, change the mode or submit the step.
export function applyPickerKey(flow: PickerFlow, buf: Buffer) {
  let run: Buffer[] = [];
  const keys = flow.ctx.keymap === 'vim' ? splitVimKeys(buf) : splitKeys(buf);

  for (const key of keys) {
    if (!isTab(key) && !isAloneKey(flow.ctx, key)) {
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

function isAloneKey(ctx: PickerContext, buf: Buffer): boolean {
  return ctx.keymap === 'vim' && (ctx.input.vim?.mode === 'normal' || !isTypedCharacter(buf));
}

function isTypedCharacter(buf: Buffer): boolean {
  const [first] = buf;

  return first !== undefined && first >= 0x20 && first !== 0x7f;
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

  const planned = planTextEdit(buf, ctx.input, {
    isLeaderKey: deps.isLeaderKey,
    keymap: ctx.keymap,
    moves:
      ctx.step === 'daemon' ||
      ctx.step === 'agent' ||
      ctx.step === 'list' ||
      ctx.step === 'ref' ||
      ctx.step === 'target',
    width: getPickerInputWidth(),
  });

  // Esc cancels a request that waits on the daemon, in either mode, because the hint says it does.
  const edit =
    isEscape(buf) && isWaiting(ctx) && planned.kind !== 'leader'
      ? { kind: 'cancel' as const }
      : planned;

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

  if (ctx.step === 'list' && edit.kind === 'none' && buf.length === 1 && buf[0] === KEY.ctrlR) {
    ctx.refusal = null;

    refreshListings(flow);

    return;
  }

  applyEdit(flow, edit);
}

function isEscape(buf: Buffer): boolean {
  return buf.length === 1 && buf[0] === KEY.esc;
}

function isWaiting(ctx: PickerContext): boolean {
  return ctx.pending !== null || (ctx.step === 'agent' && ctx.agentStepWait !== null);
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
      ctx.input =
        ctx.input.vim !== undefined && ctx.input.value === submit.value
          ? ctx.input
          : buildTextField(submit.value);

      applySubmit(flow);
    })
    .with({ kind: 'move' }, (move) => {
      ctx.selected = pickMoveTarget(ctx, move.delta);

      renderFlow(flow);
    })
    .with({ kind: 'jump' }, (jump) => {
      ctx.input = jump.field;
      ctx.selected = pickJumpTarget(ctx, jump.to);

      renderFlow(flow);
    })
    .with({ kind: 'input' }, (input) => {
      applyInput(flow, toTextField(input));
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

// The row a move lands on, one step from the row shown and never past either end of the list.
function pickMoveTarget(ctx: PickerContext, delta: number): number {
  const shown = Math.max(0, getSelectedIndex(ctx));
  const last = Math.max(0, getSelectedIndex({ ...ctx, selected: Number.MAX_SAFE_INTEGER }));

  return Math.max(0, Math.min(last, shown + delta));
}

// The row a vim jump lands on, kept inside the list so the next move starts from a shown row.
function pickJumpTarget(
  ctx: PickerContext,
  to: 'first' | 'last' | 'page-down' | 'page-up',
): number {
  const shown = Math.max(0, getSelectedIndex(ctx));
  const last = Math.max(0, getSelectedIndex({ ...ctx, selected: Number.MAX_SAFE_INTEGER }));

  return match(to)
    .with('first', () => 0)
    .with('last', () => last)
    .with('page-down', () => Math.min(last, shown + PICKER_HALF_WINDOW_ROWS))
    .with('page-up', () => Math.max(0, shown - PICKER_HALF_WINDOW_ROWS))
    .exhaustive();
}

function applyInput(flow: PickerFlow, field: TextField) {
  const ctx = flow.ctx;
  const value = field.value;

  if (ctx.step === 'target') {
    // The step takes no text, but the vim keymap still changes the field's mode on it.
    if (value === ctx.input.value) {
      ctx.input = field;

      renderFlow(flow);

      return;
    }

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

import { match } from 'ts-pattern';
import { getPickerInputWidth } from '../terminal/draw-picker';
import {
  KEY,
  buildTextField,
  isDown,
  isUp,
  planTextEdit,
  splitVimKeys,
  toTextField,
} from '../terminal/key';
import type { TextEdit } from '../terminal/key';
import { PICKER_HALF_WINDOW_ROWS } from '../terminal/picker-window-rows';
import { splitKeys } from '../terminal/split-keys';
import type { TextField } from '../terminal/text-field';
import { applyConfirmCancel, applyConfirmSubmit } from './apply-confirm-submit';
import { applyAgentCancel, applyDaemonCancel, applyDaemonSubmit } from './apply-daemon-submit';
import { applyListCancel, applyListSubmit, applyListTab, applyListText } from './apply-list-submit';
import { applyNameCancel, applyNameSubmit } from './apply-name-submit';
import { applyPromptCancel, applyPromptSubmit } from './apply-prompt-submit';
import { applyRefCancel, applyRefSubmit } from './apply-ref-submit';
import { applySpawnedKey } from './apply-spawned-key';
import { applyTargetCancel, applyTargetSubmit } from './apply-target-submit';
import { getSelectedIndex } from './collect-list-items';
import { applyAgentSubmit } from './open-agent-menu';
import { quitFlow, refreshListings, renderFlow } from './open-list';
import type { PickerContext, PickerFlow } from './picker-flow';

// Keys typed fast arrive as one chunk, and a tab inside it completes between its neighbours. Any
// other key that acts alone ends the run of typed characters, because the plan for a move, a
// selection or a submit carries none of the text before it.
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

    // A key that left the picker ends the read, so a later key never draws over the screen it left.
    if (hasLeft(flow)) {
      return;
    }

    applyPickerChunk(flow, key);
  }

  if (run.length > 0 && !hasLeft(flow)) {
    applyPickerChunk(flow, Buffer.concat(run));
  }
}

function isTab(buf: Buffer): boolean {
  return buf.length === 1 && buf[0] === KEY.tab;
}

function isAloneKey(ctx: PickerContext, buf: Buffer): boolean {
  if (ctx.keymap === 'vim') {
    return ctx.input.vim?.mode === 'normal' || !isTypedCharacter(buf);
  }

  // Enter stands alone on the daemon step, which opens the agent list, and while that list loads,
  // so the text typed after it is kept.
  return (
    isUp(buf) || isDown(buf) || (isEnter(buf) && (ctx.step === 'daemon' || isAwaitingAgents(ctx)))
  );
}

function isTypedCharacter(buf: Buffer): boolean {
  const [first] = buf;

  return first !== undefined && first >= 0x20 && first !== 0x7f;
}

function isEnter(buf: Buffer): boolean {
  return buf.length === 1 && buf[0] === KEY.enter;
}

function isAwaitingAgents(ctx: PickerContext): boolean {
  return ctx.step === 'agent' && ctx.agentStepWait !== null;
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

  // The person has not seen the agents, so only their text is taken until the list arrives.
  if (isAwaitingAgents(ctx) && edit.kind !== 'cancel' && edit.kind !== 'leader') {
    if (edit.kind === 'input') {
      applyInput(flow, toTextField(edit));
    }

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
  return ctx.pending !== null || isAwaitingAgents(ctx);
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

function applyInput(flow: PickerFlow, field: TextField) {
  const ctx = flow.ctx;
  const textChanged = field.value !== ctx.input.value;

  if (textChanged && ctx.step === 'list') {
    applyListText(flow, field);

    return;
  }

  ctx.input = field;

  // A caret move keeps the text, so the list keeps its filter and its selection.
  if (textChanged) {
    ctx.selected = 0;
  }

  renderFlow(flow);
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
      // Text and enter can arrive in one chunk, which changes the filter before it picks.
      if (ctx.input.value !== submit.value) {
        ctx.selected = 0;
        ctx.alternateURL = null;

        if (ctx.step === 'list') {
          ctx.highlightMoved = false;
        }
      }

      ctx.input =
        ctx.input.vim !== undefined && ctx.input.value === submit.value
          ? ctx.input
          : buildTextField(submit.value);

      applySubmit(flow);
    })
    .with({ kind: 'move' }, (move) => {
      ctx.selected = pickMoveTarget(ctx, move.delta);

      markHighlightMove(ctx);
      renderFlow(flow);
    })
    .with({ kind: 'jump' }, (jump) => {
      ctx.input = jump.field;
      ctx.selected = pickJumpTarget(ctx, jump.to);

      markHighlightMove(ctx);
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

// A move on a list with no row highlights nothing, so it does not count.
function markHighlightMove(ctx: PickerFlow['ctx']) {
  if (ctx.step === 'list' && getSelectedIndex(ctx) >= 0) {
    ctx.highlightMoved = true;
  }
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

function hasLeft(flow: PickerFlow): boolean {
  return flow.effects.some(
    (effect) => effect.kind === 'quit' || effect.kind === 'attach' || effect.kind === 'show-base',
  );
}

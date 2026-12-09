import { expandHome } from '@atc/core';
import { buildTextField } from '../terminal/key';
import { buildDestination, findEffectiveTarget } from './collect-list-items';
import { openRefStep, renderFlow } from './open-list';
import type { PickerFlow } from './picker-flow';

export function applyConfirmSubmit(flow: PickerFlow) {
  const ctx = flow.ctx;

  if (!applyDestination(flow, ctx.input.value.trim())) {
    renderFlow(flow);

    return;
  }

  ctx.input = buildTextField(ctx.name);
  ctx.step = 'name';

  renderFlow(flow, true);
}

export function applyConfirmCancel(flow: PickerFlow) {
  openRefStep(flow);
  renderFlow(flow, true);
}

function applyDestination(flow: PickerFlow, typed: string): boolean {
  const ctx = flow.ctx;
  const deps = flow.deps;

  if (typed === '' && ctx.autoDestination !== null) {
    ctx.destinationRepoURL = ctx.repo?.url ?? null;
    ctx.directory = '';

    return true;
  }

  const inPlace = findEffectiveTarget(ctx)?.inPlace ?? true;
  const directory = inPlace ? expandHome(typed, deps.home) : typed;

  if (!directory.startsWith('/')) {
    ctx.refusal = inPlace
      ? 'the destination must be an absolute path'
      : 'the destination must be an absolute path on the target; ~ is not expanded there';

    return false;
  }

  if (directory !== buildDestination(ctx)) {
    ctx.destination = directory;
    ctx.destinationAttempt = 1;
    ctx.destinationEdited = true;
  }

  ctx.autoDestination = null;
  ctx.destinationRepoURL = ctx.repo?.url ?? null;
  ctx.directory = buildDestination(ctx);

  return true;
}

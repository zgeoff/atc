import { AtcError } from '@atcx/contract/light';
import { pickRefusalStep } from '../overlay/pick-refusal-step';
import { cols } from '../terminal/cols';
import { buildTextField } from '../terminal/key';
import { buildSourceParams } from './build-target-param';
import { buildDestination, isGitFlow } from './collect-list-items';
import type { RequestOutcome } from './create-picker-actors';
import { formatPickerError } from './format-picker-error';
import { openListAgain, quitFlow, refreshRefs, renderFlow, sendPending } from './open-list';
import type { PickerFlow } from './picker-flow';

export function applyPromptSubmit(flow: PickerFlow) {
  sendSpawn(flow, flow.ctx.input.value.trim());
}

export function applyPromptCancel(flow: PickerFlow) {
  flow.ctx.input = buildTextField(flow.ctx.name);
  flow.ctx.step = 'name';

  renderFlow(flow, true);
}

export function sendSpawn(flow: PickerFlow, prompt: string) {
  const ctx = flow.ctx;
  const deps = flow.deps;
  const git = isGitFlow(ctx);

  sendPending(flow, {
    kind: 'spawn',
    label: git ? 'materializing the workspace…' : 'spawning…',
    params: {
      ...(git && ctx.autoDestination !== null ? {} : { cwd: ctx.directory }),
      name: ctx.name,
      prompt,
      cols: cols(),
      rows: deps.ptyRows(),
      ...(ctx.resume ? { resume: true } : {}),
      agent: ctx.agent,
      ...buildSourceParams(ctx),
    },
    prompt,
  });
}

export function applySpawnOutcome(
  flow: PickerFlow,
  outcome: Extract<RequestOutcome, { readonly kind: 'spawn' }>,
) {
  const ctx = flow.ctx;

  if (!outcome.ok) {
    applySpawnRefusal(flow, outcome.error, outcome.request.prompt);

    return;
  }

  if (outcome.sessionID === null) {
    quitFlow(flow);

    return;
  }

  flow.effects.push({ kind: 'stop' });

  if (outcome.warnings.length > 0) {
    ctx.spawnedID = outcome.sessionID;
    ctx.spawnedWarnings = outcome.warnings;
    ctx.step = 'spawned';

    renderFlow(flow, true);

    return;
  }

  flow.effects.push({ kind: 'attach', daemon: ctx.daemon, sessionID: outcome.sessionID });
}

function applySpawnRefusal(flow: PickerFlow, error: unknown, prompt: string) {
  const ctx = flow.ctx;
  const reason = formatPickerError(error);
  const code = error instanceof AtcError ? error.code : 'internal';
  const step = isGitFlow(ctx) ? pickRefusalStep(code) : null;

  if (step === 'ref') {
    refreshRefs(flow, reason);

    return;
  }

  if (step === 'destination' && ctx.autoDestination !== null) {
    // The daemon already tried the numbered directories beside its pick.
    ctx.step = 'confirm';
    ctx.input = buildTextField('');
    ctx.refusal = `${reason} · esc back`;
  } else if (step === 'destination') {
    ctx.destinationAttempt += 1;
    ctx.step = 'confirm';
    ctx.input = buildTextField(buildDestination(ctx));
    ctx.refusal = `${reason} · ⏎ use ${buildDestination(ctx)} · esc back`;
  } else if (step === 'list') {
    ctx.repo = null;
    ctx.refusal = `${reason} · esc back`;

    openListAgain(flow);

    return;
  } else if (step === 'confirm') {
    const phase =
      error instanceof AtcError && typeof error.data?.['phase'] === 'string'
        ? ` while ${error.data['phase']}`
        : '';

    ctx.step = 'confirm';
    ctx.input = buildTextField(buildDestination(ctx));
    ctx.refusal = `${reason}${phase} · esc back`;
  } else {
    ctx.refusal = `${reason} · ⏎ retry · esc back`;

    const retained = ctx.resume ? ctx.name : prompt;

    ctx.input = buildTextField(retained);
  }

  renderFlow(flow, true);
}

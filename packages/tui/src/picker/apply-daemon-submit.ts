import { buildTextField } from '../terminal/key';
import { buildDaemonList } from './collect-list-items';
import { openAgentMenu } from './open-agent-menu';
import { quitFlow, renderFlow } from './open-list';
import type { PickerFlow } from './picker-flow';

export function openFirstStep(flow: PickerFlow) {
  const ctx = flow.ctx;
  const deps = flow.deps;
  const up = deps.upDaemons();

  ctx.daemon = deps.primaryDaemon;
  ctx.agent = deps.getLastUsedAgent(ctx.daemon);

  if (up.length === 0 || (up.length === 1 && up[0] === deps.primaryDaemon)) {
    ctx.daemons = [];

    openAgentMenu(flow);

    return;
  }

  ctx.daemons = up;

  openDaemonStep(flow);
}

export function applyDaemonSubmit(flow: PickerFlow) {
  const ctx = flow.ctx;
  const row = buildDaemonList(ctx).picked;

  if (row === null) {
    renderFlow(flow);

    return;
  }

  const picked = row.value;

  if (picked !== ctx.daemon) {
    ctx.target = null;
    ctx.targets = [];
    ctx.targetGap = null;
    ctx.listedTargets = [];
    ctx.listingTarget = null;

    ctx.listings = new Map();
  }

  ctx.daemon = picked;
  ctx.step = 'agent';
  ctx.input = buildTextField('');
  ctx.agent = flow.deps.getLastUsedAgent(picked);

  openAgentMenu(flow);
}

function openDaemonStep(flow: PickerFlow) {
  const ctx = flow.ctx;

  ctx.daemons = flow.deps.upDaemons();

  if (ctx.daemons.length === 0) {
    quitFlow(flow);

    return;
  }

  ctx.step = 'daemon';
  ctx.input = buildTextField('');
  ctx.agentStepWait = null;
  ctx.pending = null;
  ctx.selected = Math.max(0, ctx.daemons.indexOf(ctx.daemon));

  flow.effects.push({ kind: 'cancel-request' });

  renderFlow(flow, true);
}

export function applyLinksChanged(flow: PickerFlow) {
  const ctx = flow.ctx;

  if (ctx.step !== 'daemon') {
    return;
  }

  const chosen = buildDaemonList(ctx).picked;

  ctx.daemons = flow.deps.upDaemons();

  if (ctx.daemons.length === 0) {
    quitFlow(flow);

    return;
  }

  const rows = buildDaemonList(ctx).rows;

  // The local daemon's name is null, so a missing row is told from it by the row itself.
  ctx.selected = Math.max(
    0,
    rows.findIndex((row) => row.value === chosen?.value),
  );

  renderFlow(flow);
}

export function applyDaemonCancel(flow: PickerFlow) {
  quitFlow(flow);
}

export function applyAgentCancel(flow: PickerFlow) {
  if (flow.ctx.daemons.length > 0) {
    openDaemonStep(flow);

    return;
  }

  quitFlow(flow);
}

export function openAgentStep(flow: PickerFlow) {
  const ctx = flow.ctx;

  if (ctx.picks.length === 1) {
    applyAgentCancel(flow);

    return;
  }

  ctx.selected = Math.max(
    0,
    ctx.picks.findIndex((pick) => pick.agent === ctx.agent),
  );

  ctx.agentStepWait = null;
  ctx.step = 'agent';

  renderFlow(flow, true);
}

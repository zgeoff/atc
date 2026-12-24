import { buildAgentList } from './collect-list-items';
import type { AgentList } from './create-picker-actors';
import { openList, renderFlow } from './open-list';
import type { AgentPick, PickerFlow } from './picker-flow';

export function openAgentMenu(flow: PickerFlow) {
  flow.ctx.agentStepWait = 'reading agents…';

  flow.effects.push({ kind: 'request', request: { kind: 'agents' } });

  renderFlow(flow, true);
}

export function applyAgentList(flow: PickerFlow, list: AgentList | null, failure: string | null) {
  const ctx = flow.ctx;
  const deps = flow.deps;

  ctx.agentStepWait = null;
  ctx.listedAgents = list?.agents ?? [];
  ctx.listedTargets = list?.targets ?? [];
  ctx.sources = list?.sources ?? [];
  ctx.picks = collectAgentPicks(ctx.listedAgents, ctx.listedTargets, ctx.resume);

  // Text typed while the list loaded filters it, and the first match beats the last-used agent.
  ctx.selected =
    ctx.input.value.trim() === ''
      ? Math.max(
          0,
          ctx.picks.findIndex((pick) => pick.agent === deps.getLastUsedAgent(ctx.daemon)),
        )
      : 0;

  // One agent is taken without the menu, so no typed text filters it out.
  const pick = ctx.picks.length === 1 ? ctx.picks[0] : buildAgentList(ctx).picked?.value;

  ctx.agent = pick?.agent ?? deps.getLastUsedAgent(ctx.daemon);

  if (failure !== null) {
    flow.effects.push({ kind: 'log', line: `agent list failed: ${failure}` });

    ctx.refusal = `cannot read the agents: ${failure} · esc cancel`;
  } else if (ctx.picks.length === 1) {
    openList(flow);

    return;
  }

  renderFlow(flow);
}

export function applyAgentSubmit(flow: PickerFlow) {
  const pick = buildAgentList(flow.ctx).picked?.value;

  if (pick === undefined) {
    renderFlow(flow);

    return;
  }

  flow.ctx.agent = pick.agent;

  openList(flow);
}

function collectAgentPicks(
  agents: AgentList['agents'],
  targets: AgentList['targets'],
  resume: boolean,
): AgentPick[] {
  const spawnable = agents.filter(
    (agent) => agent.capabilities.spawn && agent.spawnTargets.length > 0,
  );

  // An adopt resumes from history on this host, so it needs a target that runs in place.
  const inPlaceTargets = new Set(
    targets.filter((target) => target.available && target.inPlace).map((target) => target.id),
  );

  const adoptable = spawnable.filter((agent) =>
    agent.spawnTargets.some((id) => inPlaceTargets.has(id)),
  );

  const offered = resume ? adoptable : spawnable;

  return offered.map((agent) => ({ agent: agent.id, label: agent.label }));
}

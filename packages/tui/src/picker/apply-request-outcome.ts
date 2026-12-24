import { match } from 'ts-pattern';
import { applyAccessProbe, applyListText, applyReadOutcome } from './apply-list-submit';
import { applySpawnOutcome } from './apply-prompt-submit';
import { applyRefreshProbe, applyResolveProbe } from './apply-ref-submit';
import type { RequestOutcome } from './create-picker-actors';
import { applyAgentList } from './open-agent-menu';
import { renderFlow } from './open-list';
import type { PickerFlow } from './picker-flow';

export function applyRequestOutcome(flow: PickerFlow, outcome: RequestOutcome) {
  if (outcome.kind !== 'agents') {
    flow.ctx.pending = null;
  }

  match(outcome)
    .with({ kind: 'agents' }, (agents) => {
      applyAgentOutcome(flow, agents);
    })
    .with({ kind: 'read' }, (read) => {
      applyReadOutcome(flow, read);
    })
    .with({ kind: 'probe' }, (probe) => {
      match(probe.request.followUp)
        .with({ kind: 'access' }, (access) => {
          applyAccessProbe(flow, probe, access.label);
        })
        .with({ kind: 'refresh' }, (refresh) => {
          applyRefreshProbe(flow, probe, refresh.reason, refresh.repo);
        })
        .with({ kind: 'resolve' }, (resolve) => {
          applyResolveProbe(flow, probe, resolve.typed);
        })
        .exhaustive();
    })
    .with({ kind: 'spawn' }, (spawn) => {
      applySpawnOutcome(flow, spawn);
    })
    .exhaustive();
}

function applyAgentOutcome(
  flow: PickerFlow,
  outcome: Extract<RequestOutcome, { readonly kind: 'agents' }>,
) {
  const typed = flow.ctx.input;

  applyAgentList(flow, outcome.list, outcome.failure);

  // With one agent the list opens in place of the menu, so what was typed meanwhile goes to it.
  if (flow.ctx.step === 'list' && typed.value !== '') {
    applyListText(flow, typed);

    // The list opened with a draw of an empty field, so one draw of the carried text replaces both.
    const rest = flow.effects.filter((effect) => effect.kind !== 'render');

    flow.effects.splice(0, flow.effects.length, ...rest);

    renderFlow(flow, true);
  }
}

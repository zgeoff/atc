import { LOCAL_TARGET } from '@atc/config';
import { formatHomePath } from '@atc/core';
import { match } from 'ts-pattern';
import { getPickerWidth } from '../terminal/draw-picker';
import type { PickerView } from '../terminal/draw-picker';
import { formatDirName } from '../terminal/find-fuzzy-score';
import { formatModeHint } from '../terminal/format-mode-hint';
import { buildTextField } from '../terminal/key';
import { measureWidth } from '../terminal/measure-width';
import { splitToWidth } from '../terminal/split-to-width';
import type { TextField } from '../terminal/text-field';
import {
  buildAgentList,
  buildDaemonList,
  buildDestination,
  buildRefList,
  buildTargetList,
  buildWorkspaceList,
  collectEligibleTargets,
  collectShownList,
  findEffectiveTarget,
  findTabDirectory,
  isGitFlow,
  isTypedFolder,
} from './collect-list-items';
import type { PickerContext, PickerDeps, SourceListing } from './picker-flow';

export function buildPickerView(ctx: PickerContext, deps: PickerDeps): PickerView {
  const verb = ctx.resume ? 'adopt' : 'spawn';

  return match(ctx.step)
    .with('daemon', () => buildDaemonView(ctx, verb))
    .with('agent', () => buildAgentView(ctx, verb))
    .with('list', () => buildListView(ctx, deps, verb))
    .with('ref', () => buildRefView(ctx))
    .with('target', () => buildTargetView(ctx, deps.home, verb))
    .with('confirm', () => buildConfirmView(ctx))
    .with('spawned', () => ({
      title: `${verb}: started`,
      items: ctx.spawnedWarnings.flatMap((warning) => splitToWidth(warning, getPickerWidth() - 4)),
      selected: -1,
      input: buildTextField(''),
      hint: '⏎ attach · esc back',
    }))
    .with('name', () => {
      const where = isGitFlow(ctx)
        ? formatDestination(ctx)
        : formatHomePath(ctx.directory, deps.home);

      return {
        title: `${verb}: name`,
        items: [],
        selected: -1,
        input: ctx.input,
        placeholder: formatDirName(ctx.autoDestination ?? ctx.directory),
        hint: ctx.refusal ?? `session name for ${where} · ⏎ accept · esc back`,
      };
    })
    .with('prompt', () => ({
      title: 'spawn: initial prompt',
      items: [],
      selected: -1,
      input: ctx.input,
      placeholder: 'optional — ⏎ to start interactive',
      hint:
        ctx.pending?.label ?? ctx.refusal ?? 'first message for the session · ⏎ spawn · esc back',
    }))
    .exhaustive();
}

const PICK_HINT = 'type to filter · ↑↓ move · ⏎ select · esc cancel';

function buildDaemonView(ctx: PickerContext, verb: string): PickerView {
  const list = buildDaemonList(ctx);

  return {
    title: `${verb}: daemon`,
    items: list.rows.map((row) => row.shown),
    selected: list.selected,
    input: ctx.input,
    hint: ctx.refusal ?? PICK_HINT,
  };
}

function buildAgentView(ctx: PickerContext, verb: string): PickerView {
  let hint = PICK_HINT;

  if (ctx.agentStepWait !== null) {
    hint = `${ctx.agentStepWait} · esc cancel`;
  } else if (ctx.picks.length === 0 && ctx.resume) {
    hint = 'no agent can adopt a session: adopting needs a target on the daemon host · esc cancel';
  } else if (ctx.picks.length === 0) {
    hint = 'the daemon can start no agent — check agents and targets in config.json · esc cancel';
  }

  const list = buildAgentList(ctx);

  return {
    title: `${verb}: agent`,
    items: list.rows.map((row) => row.shown),
    details: new Map(
      list.rows.flatMap((row, index) =>
        row.value.agent.toLowerCase() === row.value.label.toLowerCase()
          ? []
          : [[index, row.value.agent] as const],
      ),
    ),
    selected: list.selected,
    input: ctx.input,
    hint: ctx.refusal ?? hint,
  };
}

const HINT_WIDTH = 72;

function buildListView(ctx: PickerContext, deps: PickerDeps, verb: string): PickerView {
  const list = buildWorkspaceList(ctx);
  const items = list.rows.map((row) => row.value);
  const git = [...ctx.listings].filter(([sourceID]) => isGitSource(ctx, sourceID));
  const marks = git.flatMap(([sourceID, listing]) => formatListingMark(sourceID, listing, deps));

  const failed = git.find(
    ([, listing]) => listing.status === 'failed' && listing.listedFrom !== null,
  );

  const lead =
    git.length > 0
      ? ['type to filter', '⏎ select', '^r refresh']
      : ['type to filter, or a path (/ ~ .)', '↑↓ move', '⏎ select'];

  // An 80-column terminal leaves the hint row 72 characters. When `tab complete` does not fit
  // beside the other keys, it goes and `↑↓ move` stays.
  const withTab = [...lead, 'tab complete', 'esc back'].join(' · ');

  const keys =
    findTabDirectory(list.selected, items) !== null &&
    !isTypedFolder(ctx.input.value, list.selected) &&
    withTab.length <= HINT_WIDTH
      ? withTab
      : [...lead, 'esc back'].join(' · ');

  const shown = collectShownList(ctx, list);

  return {
    title: [`${verb}: workspace`, ...marks].join(' · '),
    items: shown.rows,
    selected: shown.selected,
    highlighted: shown.highlighted,
    input: ctx.input,
    hint:
      ctx.pending?.label ??
      ctx.refusal ??
      (failed === undefined
        ? keys
        : `${failed[0]}: refresh failed: ${failed[1].notice ?? ''} · ^r retry · esc back`),
    dimmed: new Set(items.flatMap((item, index) => (item.kind === 'notice' ? [index] : []))),
  };
}

function isGitSource(ctx: PickerContext, sourceID: string): boolean {
  return ctx.sources.some((source) => source.id === sourceID && source.kind === 'git');
}

function formatListingMark(sourceID: string, listing: SourceListing, deps: PickerDeps): string[] {
  const age =
    listing.listedFrom === null
      ? null
      : `${formatAge(deps.clock.now() - listing.listedFrom)} old${listing.status === 'listing' ? ', refreshing…' : ''}`;

  const parts = [listing.scope, age].filter((part) => part !== null);

  return parts.length === 0 ? [] : [`${sourceID}: ${parts.join(' · ')}`];
}

function formatAge(ageMs: number): string {
  const minutes = Math.floor(ageMs / 60_000);

  if (minutes < 1) {
    return 'under 1m';
  }

  if (minutes < 60) {
    return `${minutes}m`;
  }

  return `${Math.floor(minutes / 60)}h`;
}

function buildRefView(ctx: PickerContext): PickerView {
  const list = buildRefList(ctx);

  return {
    title: `spawn: ref · ${ctx.repo?.label ?? ''}`,
    items: list.rows.map((row) => row.shown),
    selected: list.selected,
    input: ctx.input,
    hint: ctx.pending?.label ?? ctx.refusal ?? formatRefHint(ctx.input),
  };
}

function formatRefHint(field: TextField): string {
  const what = 'type to filter, or a full commit id';
  const full = [what, '↑↓ move', '⏎ select', 'esc back'].join(' · ');

  // the box draws its hint inside a border and a space on each side
  return measureWidth(formatModeHint(full, field)) <= getPickerWidth() - 4
    ? full
    : [what, '⏎ select', 'esc back'].join(' · ');
}

function buildTargetView(ctx: PickerContext, home: string, verb: string): PickerView {
  const git = isGitFlow(ctx);
  const what = git ? 'the repository' : formatHomePath(ctx.directory, home);
  const list = buildTargetList(ctx);
  let hint = formatTargetHint(what, ctx.input);

  if (collectEligibleTargets(ctx, git).length === 0) {
    const gap = ctx.targetGap ?? `none of these targets can run ${what}`;

    hint = `${gap} · set targets in config.json · esc back`;
  }

  return {
    title: `${verb}: target`,
    items: list.rows.map((row) => row.shown),
    selected: list.selected,
    input: ctx.input,
    hint: ctx.refusal ?? hint,
    dimmed: new Set(
      list.rows.flatMap((row, index) =>
        row.value.takesWorkspace || (!git && row.value.available && row.value.inPlace)
          ? []
          : [index],
      ),
    ),
  };
}

function formatTargetHint(what: string, field: TextField): string {
  const where = `where ${what} runs`;

  const fitted = [
    [where, 'type to filter', '↑↓ move', '⏎ select', 'esc back'],
    [where, 'type to filter', '⏎ select', 'esc back'],
  ]
    .map((keys) => keys.join(' · '))
    .find((hint) => measureWidth(formatModeHint(hint, field)) <= HINT_WIDTH);

  return fitted ?? 'type to filter · ↑↓ move · ⏎ select · esc back';
}

function buildConfirmView(ctx: PickerContext): PickerView {
  const ref = ctx.ref;
  const target = findEffectiveTarget(ctx);
  let refRow = '';

  if (ref !== null) {
    refRow = ref.ref === null ? `commit ${ref.sha}` : `${ref.ref} → ${ref.sha.slice(0, 12)}`;
  }

  return {
    title: 'spawn: confirm',
    items: [
      `source  ${ctx.repo?.url ?? ''}`,
      `ref     ${refRow}`,
      `target  ${target === null ? 'default' : `${target.id} (${target.provider})`}`,
      `dest    ${formatDestination(ctx)}`,
      `agent   ${ctx.agent}`,
    ],
    selected: -1,
    input: ctx.input,
    placeholder:
      ctx.autoDestination === null
        ? 'destination on the target'
        : 'picked on the target · or type an absolute path',
    hint: ctx.refusal ?? 'destination on the target · ⏎ continue · esc back',
  };
}

function formatDestination(ctx: PickerContext): string {
  const target = findEffectiveTarget(ctx)?.id ?? LOCAL_TARGET.id;

  return ctx.autoDestination === null
    ? `${target}:${buildDestination(ctx)}`
    : `${target}:${ctx.autoDestination}`;
}

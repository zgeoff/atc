import { getPickerInputWidth } from '../terminal/draw-picker';
import { buildTextField, planTextEdit } from '../terminal/key';
import type { PickerFlow } from './picker-flow';

export function applySpawnedKey(flow: PickerFlow, buf: Buffer) {
  const ctx = flow.ctx;
  const deps = flow.deps;

  const edit = planTextEdit(buf, buildTextField(''), {
    isLeaderKey: deps.isLeaderKey,
    keymap: 'standard',
    moves: false,
    width: getPickerInputWidth(),
  });

  if (edit.kind !== 'submit' && edit.kind !== 'cancel' && edit.kind !== 'leader') {
    return;
  }

  const sessionID = ctx.spawnedID;

  ctx.spawnedID = null;
  ctx.spawnedWarnings = [];
  ctx.step = 'agent';

  if (edit.kind === 'submit' && sessionID !== null) {
    flow.effects.push({ kind: 'attach', daemon: ctx.daemon, sessionID });

    return;
  }

  flow.effects.push({ kind: 'show-base' });
}

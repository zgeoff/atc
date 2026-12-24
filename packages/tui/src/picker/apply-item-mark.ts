import { buildItemMark, collectListItems, getListItemIndex } from './collect-list-items';
import type { ItemMark, PickerFlow } from './picker-flow';

// Puts the highlight back on the marked row after the rows changed. When that row is gone, the
// highlight lands on one the person never moved to, so enter no longer takes it over a source.
export function applyItemMark(ctx: PickerFlow['ctx'], mark: ItemMark) {
  const items = collectListItems(ctx);
  const index = getListItemIndex(items, mark);
  const found = buildItemMark(items[index]);

  ctx.selected = index;

  if (found.sourceID !== mark.sourceID || found.label !== mark.label) {
    ctx.highlightMoved = false;
  }
}

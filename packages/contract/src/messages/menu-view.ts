import { z } from 'zod';

export const MENU_VIEW_SCHEMA = z.object({
  text: z.string(),
  options: z.array(buildMenuOptionSchema()).readonly(),
  menuToken: z.string(),
});

export type MenuView = z.output<typeof MENU_VIEW_SCHEMA>;

function buildMenuOptionSchema() {
  return z.object({
    option: z.number(),

    // the number the agent prints beside the option, when it prints one
    printed: z.number().int().optional(),
    label: z.string(),
    checked: z.boolean().nullable(),
    highlighted: z.boolean(),
  });
}

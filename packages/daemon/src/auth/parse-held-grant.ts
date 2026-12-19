import type { BrokerGrant } from '@atc/plugin-api';
import { toExactOptional } from '@zgeoff/std';
import { z } from 'zod';

const NAMES_SCHEMA = z.array(z.string());

const SCOPE_SCHEMA = z.object({
  kind: z.literal('github-app'),
  owner: z.string(),
  repositories: z.union([z.literal('all'), NAMES_SCHEMA]),
});

const FILTER_SCHEMA = z.object({
  methods: NAMES_SCHEMA.optional(),
  paths: NAMES_SCHEMA.optional(),
});

const HELD_GRANT_SCHEMA = z.object({
  scope: SCOPE_SCHEMA.nullable(),
  filter: FILTER_SCHEMA.nullable(),
});

// The scope and filter a grant row recorded before a rebind granted it again, or null for a row
// that recorded none or one atc cannot read.
export function parseHeldGrant(json: string | undefined): Omit<BrokerGrant, 'secret'> | null {
  if (json === undefined) {
    return null;
  }

  const parsed = HELD_GRANT_SCHEMA.safeParse(JSON.parse(json));

  if (!parsed.success) {
    return null;
  }

  const filter = parsed.data.filter;

  return {
    scope: parsed.data.scope,
    filter: filter === null ? null : toExactOptional(filter),
  };
}

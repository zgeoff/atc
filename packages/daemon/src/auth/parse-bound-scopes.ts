import type { BrokerGrantScope } from '@atc/plugin-api';
import { z } from 'zod';

const BINDING_SECRETS_SCHEMA = z.object({ secrets: z.array(z.unknown()) });
const REPOSITORIES_SCHEMA = z.union([z.literal('all'), z.array(z.string())]);

const SCOPED_SECRET_SCHEMA = z.object({
  secret: z.string(),
  scope: z.object({ kind: z.literal('github-app'), repositories: REPOSITORIES_SCHEMA }),
});

// The scope of each github-app secret a stored binding grants, by secret.
export function parseBoundScopes(json: string): Map<string, BrokerGrantScope> {
  const parsed = BINDING_SECRETS_SCHEMA.safeParse(JSON.parse(json));

  if (!parsed.success) {
    return new Map();
  }

  return new Map(
    parsed.data.secrets.flatMap((entry) => {
      const bound = SCOPED_SECRET_SCHEMA.safeParse(entry);

      return bound.success ? [[bound.data.secret, bound.data.scope] as const] : [];
    }),
  );
}

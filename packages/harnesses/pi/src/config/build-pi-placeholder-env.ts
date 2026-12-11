import { BROKER_PLACEHOLDER } from '@atc/core';
import type { AuthProfile } from '@atc/plugin-api';

// pi-ai sends an Anthropic value with this prefix on its OAuth path, whose bearer header the broker
// overwrites; it sends any other value as an API key.
const SUBSCRIPTION_PLACEHOLDER = `sk-ant-oat01-${BROKER_PLACEHOLDER}`;

const PROFILE_VARIABLES = [
  {
    host: 'api.anthropic.com',
    header: 'authorization',
    scheme: 'bearer',
    variable: 'ANTHROPIC_OAUTH_TOKEN',
    value: SUBSCRIPTION_PLACEHOLDER,
  },
  {
    host: 'api.anthropic.com',
    header: 'x-api-key',
    scheme: 'raw',
    variable: 'ANTHROPIC_API_KEY',
    value: BROKER_PLACEHOLDER,
  },
  {
    host: 'api.openai.com',
    header: 'authorization',
    scheme: 'bearer',
    variable: 'OPENAI_API_KEY',
    value: BROKER_PLACEHOLDER,
  },
] as const;

// The variable pi-ai reads each profile's credential from, with the placeholder that the broker
// replaces on the wire. A profile for any other host or header sets no variable.
export function buildPiPlaceholderEnv(
  profiles: readonly AuthProfile[],
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    profiles.flatMap((profile) => {
      if (profile.kind === 'github' || profile.kind === 'github-app') {
        return [];
      }

      const known = PROFILE_VARIABLES.find(
        (row) =>
          row.host === profile.host &&
          row.header === profile.header.toLowerCase() &&
          row.scheme === profile.scheme,
      );

      return known === undefined ? [] : [[known.variable, known.value]];
    }),
  );
}

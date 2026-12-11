import type { AgentEntry, AgentEntryRead } from '@atc/config';
import { resolveAuthProfiles } from '@atc/config';
import { isRecord } from '@atc/core';
import type { AuthProfile } from '@atc/plugin-api';

interface PiEntryArgs {
  readonly entry: AgentEntry;
  readonly raw: Readonly<Record<string, unknown>>;
  readonly authProfiles: ReadonlyMap<string, AuthProfile>;
}

// A pi entry names the profiles a broker target signs it in with, and the pi adapter sets each
// profile's variable itself, so `auth` takes only `profiles`.
export function readPiEntry(args: PiEntryArgs): AgentEntryRead {
  const raw = args.raw['auth'];

  if (raw === undefined) {
    return { entry: args.entry, warnings: [] };
  }

  const profiles = isRecord(raw) ? raw['profiles'] : undefined;

  if (
    !isRecord(raw) ||
    !Array.isArray(profiles) ||
    profiles.length === 0 ||
    !profiles.every((name) => typeof name === 'string')
  ) {
    return { problems: ['auth must be an object with a non-empty profiles array'] };
  }

  const extra = Object.keys(raw).find((key) => key !== 'profiles');

  if (extra !== undefined) {
    return {
      problems: [
        `auth.${extra} cannot be set: atc sets the variable of each profile of a pi entry`,
      ],
    };
  }

  const selected = profiles.map(String);
  const resolution = resolveAuthProfiles(args.authProfiles, selected);

  if ('problem' in resolution) {
    return { problems: [`auth: ${resolution.problem.message}`] };
  }

  return {
    entry: { ...args.entry, auth: { profiles: selected, placeholderEnv: {} } },
    warnings: [],
  };
}

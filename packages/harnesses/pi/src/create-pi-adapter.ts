import type { AgentEntry } from '@atc/config';
import { buildAgentDefaults } from '@atc/config';
import type {
  AgentAdapter,
  AgentDefaults,
  AgentProfile,
  AuthProfile,
  SpawnOptionSpecs,
} from '@atc/plugin-api';
import { resolveHomeDir } from '@atcx/contract/light';
import { buildPiPlaceholderEnv } from './config/build-pi-placeholder-env';
import { PI_PERMISSION_MODES, PI_THINKING_LEVELS } from './config/constants';
import { PI_TOOL_NAMES } from './constants';
import { findPiSpawnRefusal } from './find-pi-spawn-refusal';
import { createPiTurnReader } from './headless/create-pi-turn-reader';
import { planPiTurn } from './headless/plan-pi-turn';

export interface PiAdapter extends AgentAdapter {
  readonly profile: AgentProfile;
}

// pi has no terminal: each turn runs the pi host under atc's own command, against the session's
// store on the daemon's machine, which also holds the transcript.
export function createPiAdapter(
  entry: AgentEntry,
  atcArgv: readonly string[],
  authProfiles: ReadonlyMap<string, AuthProfile>,
  readTranscript?: AgentAdapter['readTranscript'],
): PiAdapter {
  const defaults = buildAgentDefaults(entry, resolveHomeDir());

  return {
    id: entry.id,

    headless: {
      planTurn: (request) =>
        planPiTurn(request, {
          atcArgv,
          args: entry.args,
          env: entry.env,
          apiKeyHelper: entry.apiKeyHelper ?? null,
        }),
      createTurnReader: createPiTurnReader,
      usesBridge: true,
    },

    screenDetector: null,
    takesMessages: false,

    profile: {
      label: entry.label,
      kind: 'pi',
      bin: atcArgv[0] ?? entry.bin,
      models: null,
      spawnOptions: buildPiSpawnOptions(defaults),
      defaults,
    },

    planSpawn: null,

    // An entry with no apiKeyHelper has a credential only on a target with a broker.
    findAuthSelection: () => {
      const auth = entry.auth;

      if (auth === undefined) {
        return null;
      }

      const profiles = auth.profiles.flatMap((name) => {
        const profile = authProfiles.get(name);

        return profile === undefined ? [] : [profile];
      });

      return {
        gateway: {
          id: entry.id,

          // pi reaches each model's provider at that provider's own host, so it names no base URL.
          baseURL: '',
          auth: { profiles: auth.profiles, placeholderEnv: buildPiPlaceholderEnv(profiles) },
        },
        profiles: authProfiles,
        brokerRequired: entry.apiKeyHelper === undefined,
      };
    },

    findSpawnRefusal: (overrides) => findPiSpawnRefusal(overrides),

    planHookEvents: () => ({ events: [] }),
    loadName: () => Promise.resolve(null),

    // The root conversation lives in the daemon's store, so every turn carries on the session.
    canResume: () => true,
    planResumeCommand: () => null,

    ...(readTranscript === undefined ? {} : { readTranscript }),
  };
}

function buildPiSpawnOptions(defaults: AgentDefaults): SpawnOptionSpecs {
  return {
    model: {
      supported: true,
      values: null,
      examples: [],
      default: defaults.model ?? null,
      backendEffect: 'applied',
      note: "A model from pi-ai's catalog, as '<provider>/<model id>'. pi has no default model, so a spawn or the agent entry must set one.",
    },
    effort: {
      supported: true,
      values: PI_THINKING_LEVELS,
      examples: [],
      default: defaults.effort ?? null,
      backendEffect: 'applied',
      note: "pi's thinking level.",
    },
    tools: {
      supported: true,
      values: PI_TOOL_NAMES,
      examples: [],
      default: null,
      backendEffect: 'applied',
      note: "pi's coding tools, the whole inventory.",
    },
    skills: {
      supported: true,
      values: null,
      examples: [],
      default: null,
      backendEffect: 'applied',
      note: "Skill folders on the daemon's machine, each holding a SKILL.md, listed in pi's prompt.",
    },
    permissionMode: {
      supported: true,
      values: PI_PERMISSION_MODES,
      examples: [],
      default: defaults.permissionMode ?? null,
      backendEffect: 'applied',
      note: 'pi asks no permission, so plan enables only the read tool, and dontAsk and bypassPermissions enable every tool.',
    },
  };
}

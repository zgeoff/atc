import { join } from 'node:path';
import type { AgentEntry } from '@atc/config';
import { buildAgentDefaults } from '@atc/config';
import { resolveAgentHome, stateDir } from '@atc/config/host';
import type { AgentID } from '@atc/core';
import type {
  AgentAdapter,
  AgentDefaults,
  AgentHomeLocation,
  AgentProfile,
  GuestPaths,
  GuestSpawnPlan,
  LineInputStep,
  SpawnOptionSpecs,
  SpawnOptions,
  SpawnPlan,
  TerminalInputModes,
} from '@atc/plugin-api';
import {
  SESSION_SKILLS_FOLDER,
  STANDARD_MENU_KEYS,
  buildSessionHomeLaunch,
  formatResumeCommand,
  makeAgentEnvFileSyncer,
  planPastedLineInput,
  readSkillFiles,
  writeLocalSkillFiles,
} from '@atc/plugin-api';
import type { AgentSessionID, SessionID } from '@atcx/contract';
import { AtcError, resolveHomeDir } from '@atcx/contract/light';
import { GROK_OPTION_VALUES } from './config/grok-option-values';
import { createGrokTurnReader } from './headless/create-grok-turn-reader';
import { planGrokTurn } from './headless/plan-grok-turn';
import { buildGrokOptionArgs } from './launch-args/build-grok-option-args';
import { loadGrokName } from './load-grok-name';
import { planGrokHookEvents } from './plan-grok-hook-events';
import { findGrokMenu } from './screen/find-grok-menu';

export interface GrokAdapter extends AgentAdapter {
  readonly hookAgent: AgentID;
  readonly profile: AgentProfile;

  // Grok's TUI keeps a newline that arrives inside a burst of input, so a
  // line is pasted and then submitted.
  readonly planLineInput: (text: string, modes: TerminalInputModes) => readonly LineInputStep[];

  readonly planGuestSpawn: (opts: SpawnOptions, guest: GuestPaths) => GuestSpawnPlan;

  readonly planResumeCommand: (
    cwd: string,
    agentSessionID: AgentSessionID | undefined,
  ) => string | null;
}

const GROK_HOME_LOCATION: AgentHomeLocation = { env: 'GROK_HOME', folder: '.grok' };

// The Grok home of a terminal session with skills. A headless turn keeps a home of its own, which
// links less of the owner's home, so the two never share one.
const TERMINAL_HOME_FOLDER = 'grok-terminal-home';

// The leader flags choose how a Grok terminal shares its background service; atc runs each
// session's terminal with a service of its own.
const LEADER_FLAGS = new Set(['--leader', '--no-leader']);

export function createGrokAdapter(
  entry: AgentEntry,
  home: string | null = null,
  stateDirectory: string = stateDir,
): GrokAdapter {
  const syncEnvFile = makeAgentEnvFileSyncer(entry, stateDirectory);

  const resolveHome = (): string =>
    home ?? resolveAgentHome(GROK_HOME_LOCATION.env, GROK_HOME_LOCATION.folder);

  const defaults = buildAgentDefaults(entry, resolveHomeDir());
  const entryHome = entry.env[GROK_HOME_LOCATION.env];

  const planTerminalArgv = (opts: SpawnOptions): string[] => [
    entry.bin,
    ...buildGrokOptionArgs(
      entry.args.filter((arg) => !LEADER_FLAGS.has(arg)),
      opts,
    ),
    '--no-leader',
    ...(typeof opts.resume === 'string' ? ['--resume', opts.resume] : []),
    ...(opts.prompt === '' ? [] : [opts.prompt]),
  ];

  // A session with skills runs under a Grok home of its own, whose skills folder holds them.
  const planSpawn = (opts: SpawnOptions, session?: SessionID): SpawnPlan => {
    const argv = planTerminalArgv(opts);
    const skills = opts.skills ?? [];
    const env = Object.keys(entry.env).length === 0 ? {} : { env: entry.env };

    if (skills.length === 0) {
      return { bin: argv[0] ?? entry.bin, args: argv.slice(1), ...env };
    }

    if (session === undefined) {
      throw new AtcError('internal', 'a launch with skills needs the session it runs');
    }

    const directory = join(stateDirectory, 'sessions', session);
    const root = writeLocalSkillFiles(directory, skills);

    const launch = buildSessionHomeLaunch(
      {
        variable: GROK_HOME_LOCATION.env,
        defaultFolder: GROK_HOME_LOCATION.folder,
        home: join(directory, TERMINAL_HOME_FOLDER),
        owner: entryHome === undefined || entryHome === '' ? (home ?? null) : entryHome,
        skills: join(root, 'skills'),
      },
      argv,
    );

    return { bin: launch.bin, args: [...launch.args], ...env };
  };

  const planGuestSpawn = (opts: SpawnOptions, guest: GuestPaths): GuestSpawnPlan => {
    const argv = planTerminalArgv(opts);
    const files = readSkillFiles(opts.skills ?? []);
    const env = { ...entry.env, ...guest.sessionEnv };

    const launch =
      Object.keys(files).length === 0
        ? { bin: argv[0] ?? entry.bin, args: argv.slice(1) }
        : buildSessionHomeLaunch(
            {
              variable: GROK_HOME_LOCATION.env,
              defaultFolder: GROK_HOME_LOCATION.folder,
              home: `${guest.directory}/${TERMINAL_HOME_FOLDER}`,
              owner: null,
              skills: `${guest.directory}/${SESSION_SKILLS_FOLDER}/skills`,
            },
            argv,
          );

    return {
      bin: launch.bin,
      args: [...launch.args],
      ...(Object.keys(env).length === 0 ? {} : { env }),
      files,
    };
  };

  return {
    id: entry.id,
    hookAgent: 'grok',

    headless: {
      planTurn: (request) =>
        planGrokTurn(request, {
          grokBin: entry.bin,
          args: entry.args,
          env: entry.env,
          localHome: resolveHome(),
        }),
      createTurnReader: createGrokTurnReader,
    },

    screenDetector: null,

    findMenu: findGrokMenu,
    promptsReportBlocked: true,

    // Esc in Grok's prompt shows the scrollback, and Ctrl+c cancels the whole turn, so atc has no
    // key that dismisses the prompt.
    menuKeys: { ...STANDARD_MENU_KEYS, cancel: null },

    profile: {
      label: entry.label,
      kind: 'grok',
      bin: entry.bin,
      models: null,
      spawnOptions: buildGrokSpawnOptions(defaults),
      defaults,
    },

    takesMessages: false,
    planLineInput: planPastedLineInput,

    planSpawn,
    planGuestSpawn,

    agentHomeLocation: GROK_HOME_LOCATION,

    planHookEvents: (hookEvent, previous, sessionHost) =>
      planGrokHookEvents(hookEvent, previous, sessionHost.agentHome ?? resolveHome()),

    loadName: (source, namedBy, sessionHost) =>
      loadGrokName(sessionHost.agentHome ?? resolveHome(), source, namedBy, sessionHost.files),

    canResume: (session) => session.agentSessionID !== undefined,

    planResumeCommand: (cwd, agentSessionID) => {
      const resume = agentSessionID === undefined ? 'grok' : `grok --resume ${agentSessionID}`;

      return formatResumeCommand(cwd, resume, syncEnvFile());
    },
  };
}

function buildGrokSpawnOptions(defaults: AgentDefaults): SpawnOptionSpecs {
  return {
    model: {
      supported: true,
      values: null,
      examples: [],
      default: defaults.model ?? null,
      backendEffect: 'applied',
      note: 'A model id that grok models lists, passed as -m.',
    },
    effort: {
      supported: true,
      values: GROK_OPTION_VALUES.effortLevels,
      examples: [],
      default: defaults.effort ?? null,
      backendEffect: 'applied',
      note: 'Passed as --reasoning-effort; only a model with reasoning effort honours it.',
    },
    tools: {
      supported: true,
      values: null,
      examples: ['read_file', 'search_replace', 'run_terminal_cmd'].map((value) => ({
        value,
        resolvesTo: null,
      })),
      default: null,
      backendEffect: 'applied',
      note: "Grok's built-in tool names, the whole inventory, passed as --tools.",
    },
    skills: {
      supported: true,
      values: null,
      examples: [],
      default: null,
      backendEffect: 'applied',
      note: "Skill folders on the daemon's machine, each holding a SKILL.md. A path that ends in /* names every skill in that folder. atc copies them into the skills folder of a Grok home of the session's own, beside the owner's skills.",
    },
    permissionMode: {
      supported: true,
      values: GROK_OPTION_VALUES.permissionModes,
      examples: [],
      default: defaults.permissionMode ?? null,
      backendEffect: 'applied',
      note: "Passed as --permission-mode, in place of any in the agent's args.",
    },
  };
}

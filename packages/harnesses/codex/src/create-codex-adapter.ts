import { join } from 'node:path';
import type { AgentEntry, Config } from '@atc/config';
import { buildAgentDefaults, resolveAuthProfiles } from '@atc/config';
import { resolveAgentHome, stateDir } from '@atc/config/host';
import type { AgentID } from '@atc/core';
import type {
  AgentAdapter,
  AgentDefaults,
  AgentHomeLocation,
  AgentProfile,
  AuthSelection,
  GuestOAuthState,
  GuestPaths,
  GuestSpawnPlan,
  LineInputStep,
  MessageBridge,
  MessageBridgeRequest,
  SpawnOptionSpecs,
  SpawnOptions,
  SpawnPlan,
  TerminalInputModes,
  TurnPlan,
  TurnRequest,
} from '@atc/plugin-api';
import {
  SESSION_SKILLS_FOLDER,
  STANDARD_MENU_KEYS,
  buildArgsWithoutFlags,
  buildAuthRevisionFolder,
  buildCodexAuthFile,
  buildCodexConfig,
  buildSessionHomeLaunch,
  findCodexSignIn,
  findFlagValue,
  formatResumeCommand,
  makeAgentEnvFileSyncer,
  probeTranscriptResumable,
  readSkillFiles,
  writeLocalSkillFiles,
} from '@atc/plugin-api';
import { toAgentSessionID } from '@atcx/contract';
import type { AgentSessionID, SessionID } from '@atcx/contract';
import { AtcError, resolveHomeDir } from '@atcx/contract/light';
import { startCodexAppServerBridge } from './app-server/start-codex-app-server-bridge';
import { CODEX_OPTION_VALUES } from './config/codex-option-values';
import { CODEX_HOME_FOLDER, buildCodexGuestLaunch } from './guest-launch/build-codex-guest-launch';
import { createCodexTurnReader } from './headless/create-codex-turn-reader';
import { planCodexTurn } from './headless/plan-codex-turn';
import { buildCodexHookFile } from './hooks/build-codex-hook-file';
import { planCodexHookEvents } from './hooks/plan-codex-hook-events';
import { buildCodexOptionArgs } from './launch-args/build-codex-option-args';
import { loadCodexName } from './load-codex-name';
import { planCodexLineInput } from './plan-codex-line-input';
import { findCodexMenu } from './screen/find-codex-menu';
import { buildCodexLogSpec } from './transcript/build-codex-log-spec';
import { buildCodexTrustSeed } from './trust-seed/build-codex-trust-seed';

export interface CodexAdapter extends AgentAdapter {
  readonly hookAgent: AgentID;
  readonly profile: AgentProfile;

  readonly startMessageBridge?: (request: MessageBridgeRequest) => Promise<MessageBridge>;

  // Codex's TUI keeps a newline that arrives inside a burst of input, so a line is
  // pasted and then submitted. A slash command takes two pastes.
  readonly planLineInput: (text: string, modes: TerminalInputModes) => readonly LineInputStep[];

  readonly planGuestSpawn?: (opts: SpawnOptions, guest: GuestPaths) => GuestSpawnPlan | null;

  readonly findAuthSelection: () => AuthSelection | null;

  readonly planGuestWorkspaceTrust: (root: string) => Readonly<Record<string, string>> | null;

  readonly planResumeCommand: (
    cwd: string,
    agentSessionID: AgentSessionID | undefined,
  ) => string | null;
}

const CODEX_MODEL_FLAGS = ['-m', '--model'];
const CODEX_SANDBOX_FLAGS = ['-s', '--sandbox'];

const CODEX_BYPASS_FLAGS = new Set(['--dangerously-bypass-approvals-and-sandbox', '--yolo']);

// A headless turn sets the model and the sandbox after exec itself.
const CODEX_TURN_SET_FLAGS = [...CODEX_MODEL_FLAGS, ...CODEX_SANDBOX_FLAGS];

// The Codex home of a terminal session with skills. A headless turn keeps a home of its own, which
// links less of the owner's home, so the two never share one.
const TERMINAL_HOME_FOLDER = 'codex-terminal-home';
const NO_DAEMON_FLAG = '--no-daemon';
const REMOTE_FLAG = '--remote';
const CHATGPT_CODEX_URL = 'https://chatgpt.com/backend-api/codex';
const CHATGPT_HOST = 'chatgpt.com';
const HOOK_TRUST_FLAG = '--dangerously-bypass-hook-trust';

// A config override on the command line, which outranks every config file.
const FILE_CREDENTIALS_OVERRIDE = 'cli_auth_credentials_store="file"';

// A brokered guest's codex reads the sign-in from the file atc writes. A command-line flag
// outranks a trusted clone's own config, which could move the sign-in out of that file.
const BROKERED_CODEX_ARGS = [HOOK_TRUST_FLAG, '-c', FILE_CREDENTIALS_OVERRIDE];
const CODEX_HOME_LOCATION: AgentHomeLocation = { env: 'CODEX_HOME', folder: '.codex' };

export function createCodexAdapter(
  entry: AgentEntry,
  config?: Pick<Config, 'authProfiles'>,
  codexHome?: string,
  stateDirectory: string = stateDir,
): CodexAdapter {
  const authProfiles: Config['authProfiles'] = config?.authProfiles ?? new Map();
  const syncEnvFile = makeAgentEnvFileSyncer(entry, stateDirectory);
  const configuredHome = entry.env['CODEX_HOME'];
  const entryCodexHome = configuredHome === '' ? undefined : configuredHome;

  const resolveCodexHome = (): string =>
    codexHome ?? resolveAgentHome(CODEX_HOME_LOCATION.env, CODEX_HOME_LOCATION.folder);

  const defaults = buildAgentDefaults(entry, resolveHomeDir());

  const planTerminalArgv = (opts: SpawnOptions): string[] => [
    entry.bin,

    // Codex's shared background server runs every thread's hooks and tools in the environment
    // of the terminal that started it. Codex rejects the no-daemon option together with a
    // remote server, so omit it when the arguments already choose either.
    ...(entry.args.some(isDaemonChoiceFlag) ? [] : [NO_DAEMON_FLAG]),

    ...buildCodexOptionArgs(entry.args, opts),

    // A bare resume opens Codex's own session picker.
    ...(opts.resume === true ? ['resume'] : []),
    ...(typeof opts.resume === 'string' ? ['resume', opts.resume] : []),
    ...(opts.prompt === '' ? [] : [opts.prompt]),
  ];

  // A session with skills runs under a Codex home of its own, whose skills folder holds them.
  const planSpawn = (opts: SpawnOptions, session?: SessionID): SpawnPlan => {
    const [bin = entry.bin, ...args] = planTerminalArgv(opts);
    const skills = opts.skills ?? [];
    const env = Object.keys(entry.env).length === 0 ? {} : { env: entry.env };

    if (skills.length === 0) {
      return { bin, args, ...env };
    }

    if (session === undefined) {
      throw new AtcError('internal', 'a launch with skills needs the session it runs');
    }

    const launch = planSessionHomeLaunch(session, skills, [bin, ...args]);

    return { bin: launch.bin, args: [...launch.args], ...env };
  };

  // A local session with skills runs codex, or its App Server, under a Codex home of the
  // session's own, whose skills folder holds them.
  const planSessionHomeLaunch = (
    session: SessionID,
    skills: readonly string[],
    argv: readonly string[],
  ): { readonly bin: string; readonly args: readonly string[] } => {
    const directory = join(stateDirectory, 'sessions', session);
    const root = writeLocalSkillFiles(directory, skills);

    return buildSessionHomeLaunch(
      {
        variable: CODEX_HOME_LOCATION.env,
        defaultFolder: CODEX_HOME_LOCATION.folder,
        home: join(directory, TERMINAL_HOME_FOLDER),
        owner: entryCodexHome ?? codexHome ?? null,
        skills: join(root, 'skills'),
      },
      argv,
    );
  };

  const startAppServerBridge = (request: MessageBridgeRequest): Promise<MessageBridge> => {
    if (request.options.resume === true) {
      const refusal = new AtcError(
        'unsupported',
        `agent '${entry.id}' runs on a Codex App Server, which resumes a session by its id and has no session picker`,
        { agent: entry.id },
      );

      return Promise.reject(refusal);
    }

    const skills = request.options.skills ?? [];

    return startCodexAppServerBridge(request, {
      bin: entry.bin,
      planTerminal: (remote, thread) => planRemoteTerminal(request.options, remote, thread),
      ...(skills.length === 0
        ? {}
        : { planServer: (argv) => planSessionHomeLaunch(request.session, skills, argv) }),
    });
  };

  const planRemoteTerminal = (opts: SpawnOptions, remote: string, thread: string): SpawnPlan => {
    const args = buildArgsWithoutFlags(
      entry.args.filter((arg) => arg !== NO_DAEMON_FLAG),
      [REMOTE_FLAG],
    );

    return {
      bin: entry.bin,
      args: [
        ...buildCodexOptionArgs(args, opts),
        'resume',
        thread,
        REMOTE_FLAG,
        remote,
        ...(opts.prompt === '' ? [] : [opts.prompt]),
      ],
      agentSessionID: toAgentSessionID(thread),
    };
  };

  const planSignedInGuestSpawn = (opts: SpawnOptions, guest: GuestPaths): GuestSpawnPlan | null => {
    const env = { ...entry.env, ...guest.sessionEnv };
    const skillFiles = readSkillFiles(opts.skills ?? []);

    if (guest.auth === undefined) {
      const argv = planTerminalArgv(opts);

      const launch =
        Object.keys(skillFiles).length === 0
          ? { bin: argv[0] ?? entry.bin, args: argv.slice(1) }
          : buildSessionHomeLaunch(
              {
                variable: CODEX_HOME_LOCATION.env,
                defaultFolder: CODEX_HOME_LOCATION.folder,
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
        files: skillFiles,
      };
    }

    if (guest.atc === null) {
      return null;
    }

    const authDir = buildAuthRevisionFolder(guest.auth.revision);
    const [bin = entry.bin, ...args] = planTerminalArgv(opts);

    const launch = buildCodexGuestLaunch(guest.directory, authDir, [
      bin,
      ...BROKERED_CODEX_ARGS,
      ...args,
    ]);

    return {
      bin: launch.bin,
      args: launch.args,
      files: {
        // The launch makes a Codex home of the session's own, so the skills go in its folder.
        ...Object.fromEntries(
          Object.entries(skillFiles).map(([path, file]) => [
            `${CODEX_HOME_FOLDER}/${path.slice(SESSION_SKILLS_FOLDER.length + 1)}`,
            file,
          ]),
        ),
        ...buildBrokeredFiles(authDir, guest.auth, guest.atc),
      },
      env: { ...env, ...guest.auth.profileEnv, ...guest.auth.env, ...launch.env },
    };
  };

  const buildBrokeredFiles = (
    authDir: string,
    auth: NonNullable<GuestPaths['auth']>,
    atc: string,
  ): Record<string, string> => {
    const signIn = requireSignIn(auth.oauth ?? {});

    return {
      [`${authDir}/auth.json`]: buildCodexAuthFile(signIn.idClaims, signIn.accountID),
      [`${authDir}/config.toml`]: buildCodexConfig(auth.telemetryHost ?? null),
      [`${authDir}/hooks.json`]: buildCodexHookFile([atc]),
    };
  };

  // A brokered guest's turn seeds the guest's Codex home as its terminal launch does, since the
  // turn's own Codex home links that one.
  const planTurn = (request: TurnRequest): TurnPlan => {
    const guest = request.guest;
    const brokered = guest?.auth !== undefined && guest.atc !== null;

    const plan = planCodexTurn(request, {
      codexBin: entry.bin,
      args: [
        ...(brokered ? BROKERED_CODEX_ARGS : []),
        ...buildArgsWithoutFlags(entry.args, CODEX_TURN_SET_FLAGS).filter(
          (arg) => !CODEX_BYPASS_FLAGS.has(arg),
        ),
      ],
      env: entry.env,
      model: findFlagValue(entry.args, CODEX_MODEL_FLAGS),
      sandbox: findFlagValue(entry.args, CODEX_SANDBOX_FLAGS),
      isSandboxBypassed: entry.args.some((arg) => CODEX_BYPASS_FLAGS.has(arg)),
    });

    if (guest?.auth === undefined || guest.atc === null) {
      return plan;
    }

    const authDir = buildAuthRevisionFolder(guest.auth.revision);
    const launch = buildCodexGuestLaunch(guest.directory, authDir, [plan.bin, ...plan.args]);

    return {
      ...plan,
      bin: launch.bin,
      args: launch.args,
      env: { ...plan.env, ...launch.env },
      files: { ...plan.files, ...buildBrokeredFiles(authDir, guest.auth, guest.atc) },
    };
  };

  const requireSignIn = (
    states: Readonly<Record<string, GuestOAuthState>>,
  ): {
    readonly idClaims: Readonly<Record<string, unknown>>;
    readonly accountID: string;
  } => {
    const secret = findChatGPTSecret();
    const state = secret === null ? undefined : states[secret];
    const name = secret ?? 'the oauth secret';
    const renew = `sign Codex in again and give the broker the new refresh token for ${name}`;

    if (state?.status !== 'ready') {
      throw new AtcError(
        'auth_signin_needed',
        `agent '${entry.id}' signs in through ${name}, whose sign-in in the broker is ${state?.status ?? 'not listed'}; ${renew}`,
        { agent: entry.id, secret, status: state?.status ?? null },
      );
    }

    const signIn = findCodexSignIn(state);

    if (signIn === null) {
      throw new AtcError(
        'auth_signin_needed',
        `agent '${entry.id}' signs in through ${name}, whose ID token in the broker holds no ChatGPT account id; ${renew}`,
        { agent: entry.id, secret, status: state.status },
      );
    }

    return signIn;
  };

  const findChatGPTSecret = (): string | null => {
    const auth = entry.auth;

    if (auth === undefined) {
      return null;
    }

    const resolution = resolveAuthProfiles(authProfiles, auth.profiles);

    if ('problem' in resolution) {
      return null;
    }

    const found = resolution.resolved.secrets.find((secret) =>
      secret.rules.some((rule) => rule.host === CHATGPT_HOST),
    );

    return found?.secret ?? null;
  };

  return {
    id: entry.id,
    hookAgent: 'codex',

    headless: {
      planTurn,
      createTurnReader: createCodexTurnReader,
    },

    screenDetector: null,

    findMenu: findCodexMenu,
    promptsReportBlocked: true,
    menuKeys: STANDARD_MENU_KEYS,

    profile: {
      label: entry.label,
      kind: 'codex',
      bin: entry.bin,
      models: null,
      spawnOptions: buildCodexSpawnOptions(entry, defaults),
      defaults,
    },

    takesMessages: entry.appServer === true,

    ...(entry.appServer === true ? { startMessageBridge: startAppServerBridge } : {}),

    planLineInput: planCodexLineInput,

    canResume: probeTranscriptResumable,

    planGuestSpawn: planSignedInGuestSpawn,

    planSpawn,

    findAuthSelection: () => {
      const auth = entry.auth;

      if (auth === undefined) {
        return null;
      }

      return {
        gateway: { id: entry.id, baseURL: CHATGPT_CODEX_URL, auth },
        profiles: authProfiles,
        brokerRequired: false,
      };
    },

    planGuestWorkspaceTrust: (root) => {
      if (entry.auth === undefined) {
        return null;
      }

      return buildCodexTrustSeed(root);
    },

    planHookEvents: (hookEvent, previous) => planCodexHookEvents(hookEvent, previous),

    agentHomeLocation: CODEX_HOME_LOCATION,

    logFiles: buildCodexLogSpec(resolveCodexHome, entryCodexHome),

    loadName: (source, namedBy, sessionHost) =>
      loadCodexName(
        sessionHost.agentHome ?? resolveCodexHome(),
        source,
        namedBy,
        sessionHost.files,
      ),

    planResumeCommand: (cwd, agentSessionID) => {
      const resume =
        agentSessionID === undefined ? 'codex resume' : `codex resume ${agentSessionID}`;

      return formatResumeCommand(cwd, resume, syncEnvFile());
    },
  };
}

function isDaemonChoiceFlag(arg: string): boolean {
  return arg === NO_DAEMON_FLAG || arg === REMOTE_FLAG || arg.startsWith(`${REMOTE_FLAG}=`);
}

function buildCodexSpawnOptions(entry: AgentEntry, defaults: AgentDefaults): SpawnOptionSpecs {
  return {
    model: {
      supported: true,
      values: null,
      examples: [],
      default: defaults.model ?? findFlagValue(entry.args, CODEX_MODEL_FLAGS),
      backendEffect: 'applied',
      note: 'A model name, passed as -m.',
    },

    // Codex documents reasoning effort as whatever the selected model advertises, with no closed
    // list of levels.
    effort: {
      supported: true,
      values: CODEX_OPTION_VALUES.effortLevels,
      examples: ['low', 'medium', 'high'].map((value) => ({ value, resolvesTo: null })),
      default: defaults.effort ?? null,
      backendEffect: 'applied',
      note: "A reasoning effort the session's model advertises, passed as -c model_reasoning_effort.",
    },
    skills: {
      supported: true,
      values: null,
      examples: [],
      default: null,
      backendEffect: 'applied',
      note: "Skill folders on the daemon's machine, each holding a SKILL.md. A path that ends in /* names every skill in that folder. atc copies them into the skills folder of a Codex home of the session's own, beside the owner's skills.",
    },
    permissionMode: {
      supported: true,
      values: CODEX_OPTION_VALUES.permissionModes,
      examples: [],
      default: defaults.permissionMode ?? null,
      backendEffect: 'applied',
      note: 'bypassPermissions passes --dangerously-bypass-approvals-and-sandbox; default runs Codex with its own approvals and sandbox.',
    },
  };
}

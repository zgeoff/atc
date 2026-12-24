import type { Config, WorkspacesConfig } from '@atc/config';
import { DEFAULT_GIT_TRANSPORTS } from '@atc/config';
import type { AgentID } from '@atc/core';
import type { DaemonName } from '../fleet/session-key';
import { buildTextField } from '../terminal/key';
import type { PickerContext } from './picker-flow';

const NO_WORKSPACES: WorkspacesConfig = {
  gitTransports: DEFAULT_GIT_TRANSPORTS,
  root: null,
  targetRoots: new Map(),
  cleanup: { enabled: true, check: 'unpushed' },
  gitCredentials: new Map(),
};

const NO_SETTINGS: Pick<Config, 'keymap' | 'workspaces'> = {
  workspaces: NO_WORKSPACES,
  keymap: 'vim',
};

export function buildPickerContext(
  resume: boolean,
  agent: AgentID,
  daemon: DaemonName,
  settings: Pick<Config, 'keymap' | 'workspaces'> = NO_SETTINGS,
): PickerContext {
  return {
    step: 'agent',
    resume,
    daemon,
    daemons: [],
    sources: [],
    sourceIndex: -1,
    input: buildTextField(''),
    selected: 0,
    picks: [],
    listedAgents: [],
    listedTargets: [],
    agentStepWait: null,
    listings: new Map(),
    listingTarget: null,
    listMark: null,
    highlightMoved: false,
    completed: null,
    held: { rows: [], selected: -1 },
    completion: null,
    workspaces: settings.workspaces,
    keymap: settings.keymap,
    directory: '',
    targets: [],
    target: null,
    targetGap: null,
    gitPick: null,
    alternateURL: null,
    repo: null,
    ref: null,
    destination: '',
    destinationAttempt: 1,
    destinationEdited: false,
    destinationRepoURL: null,
    autoDestination: null,
    name: '',
    agent,
    refusal: null,
    pending: null,
    spawnedID: null,
    spawnedWarnings: [],
  };
}

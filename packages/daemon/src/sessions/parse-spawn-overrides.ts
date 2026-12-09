import type { SpawnOverrides } from '@atc/plugin-api';
import { findPluginDirProblem } from '@atc/plugin-api';
import { CONTROL_CHARACTER } from '@atc/protocol';
import type { AgentEntry, SpawnOptionEntry } from './build-agent-list';

interface RequestedOverrides {
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly pluginDirs?: readonly string[] | undefined;
  readonly tools?: readonly string[] | undefined;
}

interface SpawnRefusal {
  readonly ok: false;
  readonly code: 'bad_args' | 'unsupported' | 'unsupported_operation';
  readonly message: string;
  readonly problem?: string;
}

type ParsedOverrides = { readonly ok: true; readonly overrides: SpawnOverrides } | SpawnRefusal;

export function parseSpawnOverrides(
  agent: AgentEntry,
  requested: RequestedOverrides,
): ParsedOverrides {
  const model = requested.model;
  const effort = requested.effort;
  const pluginDirs = requested.pluginDirs;
  const tools = requested.tools;

  const refusal =
    (model === undefined
      ? null
      : findOptionRefusal(agent.id, 'model', agent.spawnOptions.model, model)) ??
    (effort === undefined
      ? null
      : findOptionRefusal(agent.id, 'effort', agent.spawnOptions.effort, effort)) ??
    (pluginDirs === undefined || pluginDirs.length === 0
      ? null
      : findPluginDirsRefusal(agent.id, agent.spawnOptions.pluginDirs, pluginDirs)) ??
    (tools === undefined ? null : findToolsRefusal(agent.id, agent.spawnOptions.tools, tools));

  if (refusal !== null) {
    return refusal;
  }

  return {
    ok: true,
    overrides: {
      ...(model === undefined ? {} : { model }),
      ...(effort === undefined ? {} : { effort }),
      ...(pluginDirs === undefined || pluginDirs.length === 0 ? {} : { pluginDirs }),
      ...(tools === undefined ? {} : { tools }),
    },
  };
}

const MAX_VALUE_LENGTH = 200;

function findOptionRefusal(
  agentID: string,
  name: 'model' | 'effort',
  option: SpawnOptionEntry,
  value: string,
): SpawnRefusal | null {
  if (!option.available) {
    const reason = option.supported ? 'is not installed on this host' : `takes no ${name}`;

    return { ok: false, code: 'unsupported', message: `agent '${agentID}' ${reason}` };
  }

  if (value === '' || value.length > MAX_VALUE_LENGTH) {
    return {
      ok: false,
      code: 'bad_args',
      message: `${name} must be 1 to ${MAX_VALUE_LENGTH} characters`,
    };
  }

  if (value.startsWith('-') || CONTROL_CHARACTER.test(value)) {
    return {
      ok: false,
      code: 'bad_args',
      message: `${name} must not start with '-' or hold control characters`,
    };
  }

  if (option.values !== null && !option.values.includes(value)) {
    return {
      ok: false,
      code: 'bad_args',
      message: `agent '${agentID}' takes ${name} ${option.values.join(', ')}; got '${value}'`,
    };
  }

  return null;
}

function findPluginDirsRefusal(
  agentID: string,
  option: SpawnOptionEntry | undefined,
  dirs: readonly string[],
): SpawnRefusal | null {
  if (option?.available !== true) {
    const reason =
      option?.supported === true
        ? "takes pluginDirs only on a target on the daemon's machine where it is installed"
        : 'takes no pluginDirs';

    return { ok: false, code: 'unsupported', message: `agent '${agentID}' ${reason}` };
  }

  const problem =
    dirs.map((directory) => findPluginDirProblem(directory)).find((found) => found !== null) ??
    null;

  return problem === null ? null : { ok: false, code: 'bad_args', message: problem };
}

// The tool names reach the agent's command line joined by commas, so a name holds no comma and
// never reads as a flag.
function findToolsRefusal(
  agentID: string,
  option: SpawnOptionEntry,
  tools: readonly string[],
): SpawnRefusal | null {
  if (!option.supported) {
    return {
      ok: false,
      code: 'unsupported_operation',
      message: `agent '${agentID}' has no tool inventory, so it takes no tools`,
      problem: 'no_tool_inventory',
    };
  }

  if (!option.available) {
    return {
      ok: false,
      code: 'unsupported',
      message: `agent '${agentID}' is not installed on this host`,
    };
  }

  const invalid = tools.find(
    (tool) =>
      tool === '' ||
      tool.length > MAX_VALUE_LENGTH ||
      tool.startsWith('-') ||
      tool.includes(',') ||
      CONTROL_CHARACTER.test(tool),
  );

  return invalid === undefined
    ? null
    : {
        ok: false,
        code: 'bad_args',
        message: `tool '${invalid}' must be 1 to ${MAX_VALUE_LENGTH} characters, with no comma or control character, and must not start with '-'`,
      };
}

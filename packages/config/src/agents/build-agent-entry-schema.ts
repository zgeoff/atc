import { isRecord } from '@atc/core';
import type { AuthProfile, PluginConfigContext } from '@atc/plugin-api';
import { findPluginDirProblem } from '@atc/plugin-api';
import { PERMISSION_MODES } from '@atcx/contract';
import type { PermissionMode } from '@atcx/contract';
import { z } from 'zod';
import type { AgentEntry, AgentKind, AgentOptionValues, ParsedAgentEntry } from './agent-entry';

interface AgentEntryReadArgs {
  readonly entry: AgentEntry;
  readonly raw: Readonly<Record<string, unknown>>;
  readonly authProfiles: ReadonlyMap<string, AuthProfile>;
}

export type AgentEntryRead = ParsedAgentEntry | { readonly problems: readonly string[] };

interface AgentEntrySpec {
  readonly kind: AgentKind;
  readonly fields: readonly string[];
  readonly defaultLabel: string;
  readonly optionValues: AgentOptionValues;
  readonly read?: (args: AgentEntryReadArgs) => AgentEntryRead;
}

export function buildAgentEntrySchema(
  spec: AgentEntrySpec,
  context: PluginConfigContext,
): z.ZodType<ParsedAgentEntry> {
  return z.unknown().transform((raw, ctx) => {
    const read = parseAgentEntryFields(raw, spec, context);

    if ('problems' in read) {
      for (const message of read.problems) {
        ctx.addIssue({ code: 'custom', message });
      }

      return z.NEVER;
    }

    return read;
  });
}

function parseAgentEntryFields(
  raw: unknown,
  spec: AgentEntrySpec,
  context: PluginConfigContext,
): AgentEntryRead {
  if (!isRecord(raw) || Array.isArray(raw)) {
    return { problems: ['the entry must be an object'] };
  }

  const problems = [
    ...collectFieldProblems(raw, spec, context.foreignFields),
    ...collectOptionValueProblems(raw, spec),
  ];

  if (problems.length > 0) {
    return { problems };
  }

  const entry = buildEntry(context.entryID, spec, raw);

  return spec.read === undefined
    ? { entry, warnings: [] }
    : spec.read({ entry, raw, authProfiles: context.authProfiles });
}

const COMMON_FIELDS: ReadonlySet<string> = new Set([
  'kind',
  'label',
  'mark',
  'bin',
  'args',
  'env',
  'skills',
  'permissionMode',
  'model',
  'effort',
]);

function collectFieldProblems(
  raw: Readonly<Record<string, unknown>>,
  spec: AgentEntrySpec,
  foreignFields: ReadonlySet<string>,
): string[] {
  const problems: string[] = [];

  for (const [name, value] of Object.entries(raw)) {
    if (!COMMON_FIELDS.has(name) && !spec.fields.includes(name)) {
      const problem = foreignFields.has(name)
        ? `${name} is not valid for kind ${spec.kind}`
        : `unknown field ${name}`;

      problems.push(problem);
      continue;
    }

    const problem = findFieldProblem(name, value);

    if (problem !== null) {
      problems.push(problem);
      continue;
    }

    if (name === 'env' && isStringRecord(value)) {
      problems.push(...collectEnvNameProblems(value));
    }
  }

  return problems;
}

interface FieldCheck {
  readonly schema: z.ZodType;
  readonly problem: string;
}

const NON_EMPTY_STRING = z.string().min(1);

// oxlint-disable-next-line no-control-regex -- control characters are what the pattern matches
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F]/u;

// A value that reaches the agent's command line as a flag's value, which must never read as a flag.
const FLAG_VALUE = z
  .string()
  .min(1)
  .max(200)
  .refine((value) => !value.startsWith('-') && !CONTROL_CHARACTER.test(value));

// `kind` and `auth` are left out: `kind` is checked before the entry reaches its kind,
// and each kind checks `auth` itself.
const FIELD_CHECKS: ReadonlyMap<string, FieldCheck> = new Map([
  ['label', { schema: NON_EMPTY_STRING, problem: 'label must be a non-empty string' }],
  ['mark', { schema: NON_EMPTY_STRING, problem: 'mark must be a non-empty string' }],
  ['bin', { schema: NON_EMPTY_STRING, problem: 'bin must be a non-empty string' }],
  ['baseURL', { schema: NON_EMPTY_STRING, problem: 'baseURL must be a non-empty string' }],
  [
    'apiKeyHelper',
    { schema: NON_EMPTY_STRING, problem: 'apiKeyHelper must be a non-empty string' },
  ],
  ['args', { schema: z.array(z.string()), problem: 'args must be an array of strings' }],
  [
    'env',
    { schema: z.record(z.string(), z.string()), problem: 'env must be an object of strings' },
  ],
  [
    'settings',
    { schema: z.record(z.string(), z.unknown()), problem: 'settings must be an object' },
  ],
  ['appServer', { schema: z.boolean(), problem: 'appServer must be true or false' }],
  [
    'pluginDirs',
    {
      schema: z.array(z.string().refine((directory) => findPluginDirProblem(directory) === null)),
      problem:
        'pluginDirs must be an array of absolute paths or paths that start with ~/, each without a .. segment or control characters',
    },
  ],
  [
    'skills',
    {
      schema: z.array(z.string().refine((directory) => findPluginDirProblem(directory) === null)),
      problem:
        'skills must be an array of absolute paths or paths that start with ~/, each without a .. segment or control characters',
    },
  ],
  [
    'permissionMode',
    {
      schema: z.enum(PERMISSION_MODES),
      problem: `permissionMode must be one of ${PERMISSION_MODES.join(', ')}`,
    },
  ],
  [
    'model',
    {
      schema: FLAG_VALUE,
      problem:
        "model must be 1 to 200 characters, must not start with '-', and holds no control characters",
    },
  ],
  [
    'effort',
    {
      schema: FLAG_VALUE,
      problem:
        "effort must be 1 to 200 characters, must not start with '-', and holds no control characters",
    },
  ],
]);

function findFieldProblem(name: string, value: unknown): string | null {
  const check = FIELD_CHECKS.get(name);

  if (check === undefined || check.schema.safeParse(value).success) {
    return null;
  }

  return check.problem;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    isRecord(value) &&
    !Array.isArray(value) &&
    Object.values(value).every((fieldValue) => typeof fieldValue === 'string')
  );
}

// A shell variable name, since a resume command sources the entry's env
// from a shell file.
const SHELL_VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

function collectEnvNameProblems(env: Readonly<Record<string, string>>): string[] {
  return Object.keys(env).flatMap((key) => {
    if (!SHELL_VARIABLE_NAME.test(key)) {
      return [
        `env key ${JSON.stringify(key)} is not a variable name: use letters, digits and underscores, and start with a letter or underscore`,
      ];
    }

    return key.startsWith('ATC_')
      ? [`env must not set ${key}, which atc keeps for the variables it sets itself`]
      : [];
  });
}

// A value that passes its field's check but that the kind's harness can't honour.
function collectOptionValueProblems(
  raw: Readonly<Record<string, unknown>>,
  spec: AgentEntrySpec,
): string[] {
  const mode = raw['permissionMode'];
  const effort = raw['effort'];
  const levels = spec.optionValues.effortLevels;

  return [
    ...(isPermissionMode(mode) && !spec.optionValues.permissionModes.includes(mode)
      ? [
          `permissionMode ${mode} is not one that kind ${spec.kind} honours: use ${spec.optionValues.permissionModes.join(', ')}`,
        ]
      : []),
    ...(typeof effort === 'string' && levels !== null && !levels.includes(effort)
      ? [`effort ${effort} is not one that kind ${spec.kind} honours: use ${levels.join(', ')}`]
      : []),
  ];
}

function isPermissionMode(value: unknown): value is PermissionMode {
  return PERMISSION_MODES.some((mode) => mode === value);
}

function buildEntry(
  id: string,
  spec: AgentEntrySpec,
  raw: Readonly<Record<string, unknown>>,
): AgentEntry {
  const label = raw['label'];
  const mark = raw['mark'];
  const bin = raw['bin'];
  const args = raw['args'];
  const env = raw['env'];
  const settings = raw['settings'];
  const baseURL = raw['baseURL'];
  const apiKeyHelper = raw['apiKeyHelper'];
  const appServer = raw['appServer'];
  const pluginDirs = raw['pluginDirs'];
  const skills = raw['skills'];
  const permissionMode = raw['permissionMode'];
  const model = raw['model'];
  const effort = raw['effort'];
  const markSource = typeof mark === 'string' ? mark : id;
  const defaultLabel = id === spec.kind ? spec.defaultLabel : id;

  return {
    id,
    kind: spec.kind,
    label: typeof label === 'string' ? label : defaultLabel,
    mark: String.fromCodePoint(markSource.codePointAt(0) ?? 0),
    bin: typeof bin === 'string' ? bin : spec.kind,
    args: Array.isArray(args) ? args.map(String) : [],
    env: isStringRecord(env) ? env : {},
    ...(isRecord(settings) ? { settings } : {}),
    ...(typeof baseURL === 'string' ? { baseURL } : {}),
    ...(typeof apiKeyHelper === 'string' ? { apiKeyHelper } : {}),
    ...(typeof appServer === 'boolean' ? { appServer } : {}),
    ...(Array.isArray(pluginDirs) && pluginDirs.length > 0
      ? { pluginDirs: pluginDirs.map(String) }
      : {}),
    ...(Array.isArray(skills) && skills.length > 0 ? { skills: skills.map(String) } : {}),
    ...(isPermissionMode(permissionMode) ? { permissionMode } : {}),
    ...(typeof model === 'string' ? { model } : {}),
    ...(typeof effort === 'string' ? { effort } : {}),
  };
}

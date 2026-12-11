import { BROKER_PLACEHOLDER, isRecord } from '@atc/core';
import type { AuthProfile } from '@atc/plugin-api';
import { buildTelemetryEnv } from '../env/build-telemetry-env';
import { isEnvName } from '../env/is-env-name';
import { isReservedEnvName } from '../env/is-reserved-env-name';

interface AuthProfiles {
  readonly profiles: ReadonlyMap<string, AuthProfile>;
  readonly errors: readonly string[];
}

export function collectAuthProfiles(raw: unknown): AuthProfiles {
  if (raw === undefined) {
    return { profiles: new Map(), errors: [] };
  }

  if (!isRecord(raw) || Array.isArray(raw)) {
    return { profiles: new Map(), errors: ['authProfiles must be an object of named profiles'] };
  }

  const profiles = new Map<string, AuthProfile>();

  const errors: string[] = [];

  for (const [name, entry] of Object.entries(raw)) {
    const parsed = parseAuthProfile(name, entry);

    if (typeof parsed === 'string') {
      errors.push(`authProfiles.${name}: ${parsed}`);
    } else {
      profiles.set(name, parsed);
    }
  }

  return { profiles, errors };
}

// Matches the host as a CONNECT request carries it. The last label must start with a letter
// so an IP address never matches.
const BROKER_HOST = /^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z][a-z0-9-]{0,62}$/u;
const BROKER_HOST_MAX = 253;

function parseAuthProfile(name: string, entry: unknown): AuthProfile | string {
  if (!isRecord(entry) || Array.isArray(entry)) {
    return 'a profile must be an object';
  }

  const secret = entry['secret'];
  const host = entry['host'];
  const header = entry['header'];
  const scheme = entry['scheme'];
  const dependencies = entry['dependencies'];
  const kind = entry['kind'] ?? 'custom';

  if (kind !== 'custom' && kind !== 'oauth' && kind !== 'github' && kind !== 'github-app') {
    return 'kind must be custom, oauth, github, or github-app, the kinds atc binds';
  }

  if (typeof secret !== 'string' || secret === '') {
    return 'secret must be the name of a broker secret';
  }

  if (
    dependencies !== undefined &&
    (!Array.isArray(dependencies) || !dependencies.every((dep) => typeof dep === 'string'))
  ) {
    return 'dependencies must be an array of profile names';
  }

  if (kind === 'github' || kind === 'github-app') {
    const extra = ['host', 'header', 'scheme', 'user'].find((key) => entry[key] !== undefined);

    if (extra !== undefined) {
      return `${extra} cannot be set on a ${kind} profile, whose hosts and headers the broker's ${kind} secret fixes`;
    }

    if (entry['env'] !== undefined) {
      return `env cannot be set on a ${kind} profile, whose placeholders the broker's ${kind} secret sets`;
    }

    if (entry['telemetry'] !== undefined) {
      return `telemetry cannot be set on a ${kind} profile, which names no host to send records to`;
    }

    if (kind === 'github') {
      return { name, secret, kind, env: {}, dependencies: dependencies ?? [] };
    }

    const repos = entry['repos'] ?? 'session';

    if (repos !== 'session' && repos !== 'all') {
      return "repos must be session, for the session's own repo, or all, for every repo the installation covers";
    }

    return { name, secret, kind, repos, env: {}, dependencies: dependencies ?? [] };
  }

  if (typeof host !== 'string' || host.length > BROKER_HOST_MAX || !BROKER_HOST.test(host)) {
    return 'host must be a lowercase hostname such as api.example.com';
  }

  if (typeof header !== 'string' || header === '') {
    return 'header must be a header name such as authorization';
  }

  if (scheme !== 'bearer' && scheme !== 'raw') {
    return 'scheme must be bearer or raw, the schemes atc binds';
  }

  if (entry['user'] !== undefined) {
    return 'user pairs only with the basic scheme, which atc does not bind';
  }

  const env = parseProfileEnv(entry['env'], host);

  if (typeof env === 'string') {
    return env;
  }

  const telemetry = parseTelemetry(entry['telemetry']);

  if (typeof telemetry === 'string') {
    return telemetry;
  }

  if (telemetry?.logs === true) {
    const set = Object.keys(buildTelemetryEnv(host)).find((key) => env[key] !== undefined);

    if (set !== undefined) {
      return `env.${set} cannot be set together with telemetry, which sets it`;
    }
  }

  return {
    name,
    secret,
    kind,
    host,
    header,
    scheme,
    env,
    ...(telemetry === undefined ? {} : { telemetry }),
    dependencies: dependencies ?? [],
  };
}

function parseProfileEnv(raw: unknown, host: string): Record<string, string> | string {
  if (raw === undefined) {
    return {};
  }

  if (!isRecord(raw) || Array.isArray(raw)) {
    return 'env must be an object of variable names';
  }

  const env: Record<string, string> = {};

  for (const [key, value] of Object.entries(raw)) {
    if (!isEnvName(key)) {
      return `env.${key} is not a variable name: use capital letters, digits and underscores`;
    }

    if (isReservedEnvName(key)) {
      return `env.${key} cannot be set: atc or the broker sets or reserves it`;
    }

    // The broker swaps the real credential in for the placeholder, so a profile never holds a
    // credential; any other value could be one.
    if (value !== BROKER_PLACEHOLDER && value !== `https://${host}`) {
      return `env.${key} must be ${BROKER_PLACEHOLDER} or https://${host}`;
    }

    env[key] = value;
  }

  return env;
}

function parseTelemetry(raw: unknown): { readonly logs: boolean } | string | undefined {
  if (raw === undefined) {
    return undefined;
  }

  if (!isRecord(raw) || Array.isArray(raw)) {
    return 'telemetry must be an object with a logs key';
  }

  const extra = Object.keys(raw).find((key) => key !== 'logs');

  if (extra !== undefined) {
    return `telemetry.${extra} cannot be set: logs is the only signal atc sends`;
  }

  const logs = raw['logs'];

  if (typeof logs !== 'boolean') {
    return 'telemetry.logs must be true or false';
  }

  return { logs };
}

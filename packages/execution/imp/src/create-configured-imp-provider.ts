import { isAbsolute } from 'node:path';
import { isEnvName, isReservedEnvName } from '@atc/config';
import { isRecord } from '@atc/core';
import { SESSION_ENV_NAMES } from '@atcx/contract/light';
import { readImpToken } from './auth/read-imp-token';
import { createImpClientPort } from './client/create-imp-client-port';
import { createImpProvider } from './create-imp-provider';
import type { ImpProvider } from './create-imp-provider';

interface ImpProviderBuild {
  readonly provider: ImpProvider | null;
  readonly problem: string | null;
}

export function createConfiguredImpProvider(
  id: string,
  options: Readonly<Record<string, unknown>>,
  version: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): ImpProviderBuild {
  const url = options['url'];

  if (typeof url !== 'string' || url === '') {
    return { provider: null, problem: null };
  }

  const source = loadTokenSource(id, options, env);

  if (typeof source === 'string') {
    return { provider: null, problem: source };
  }

  const impPrefix = options['impPrefix'];

  // impd accepts imp names of at most 31 characters, and each name adds a 20-character host key
  // to this prefix, so the prefix can hold at most 11.
  if (impPrefix !== undefined && !isImpPrefix(impPrefix)) {
    return {
      provider: null,
      problem: `target ${JSON.stringify(id)} must give impPrefix as a lowercase letter followed by up to 10 lowercase letters, digits or hyphens, so every imp name it builds is one impd accepts`,
    };
  }

  const rebindChangedAuth = options['rebindChangedAuth'];

  if (rebindChangedAuth !== undefined && typeof rebindChangedAuth !== 'boolean') {
    return {
      provider: null,
      problem: `target ${JSON.stringify(id)} must give rebindChangedAuth as true or false`,
    };
  }

  const dropSysAdmin = options['dropSysAdmin'];

  if (dropSysAdmin !== undefined && typeof dropSysAdmin !== 'boolean') {
    return {
      provider: null,
      problem: `target ${JSON.stringify(id)} must give dropSysAdmin as true or false`,
    };
  }

  const sessionEnv = parseSessionEnv(id, options['sessionEnv']);

  if (typeof sessionEnv === 'string') {
    return { provider: null, problem: sessionEnv };
  }

  const maxMemoryMib = parseMaxMemoryMib(id, options['maxMemoryMib'], options['memoryMib']);

  if (typeof maxMemoryMib === 'string') {
    return { provider: null, problem: maxMemoryMib };
  }

  const cloneMirror = parseCloneMirror(id, options['cloneMirror']);

  if (typeof cloneMirror === 'string') {
    return { provider: null, problem: cloneMirror };
  }

  const provider = createImpProvider(
    createImpClientPort({ url, readToken: source.readToken }),
    {
      ...(impPrefix === undefined ? {} : { impPrefix }),
      ...(sessionEnv === null ? {} : { sessionEnv }),
      ...(rebindChangedAuth === undefined ? {} : { rebindChangedAuth }),
      ...(dropSysAdmin === undefined ? {} : { dropSysAdmin }),
      ...pickString(options, 'image'),
      ...pickString(options, 'guestDir'),
      ...pickString(options, 'guestATC'),
      ...(typeof options['memoryMib'] === 'number' ? { memoryMib: options['memoryMib'] } : {}),
      ...(maxMemoryMib === null ? {} : { maxMemoryMib }),
      ...(cloneMirror === null ? {} : { cloneMirror }),
    },
    { version },
  );

  return { provider, problem: null };
}

// A function rather than a string, so a token from a file is read again on each call
// and picks up changes to the file.
interface TokenSource {
  readonly readToken: () => string | null;
}

function loadTokenSource(
  id: string,
  options: Readonly<Record<string, unknown>>,
  env: Readonly<Record<string, string | undefined>>,
): TokenSource | string {
  const tokenEnv = options['tokenEnv'];
  const tokenFile = options['tokenFile'];
  const target = JSON.stringify(id);

  if (tokenEnv !== undefined && tokenFile !== undefined) {
    return `target ${target} must give its impd token through tokenEnv or tokenFile, not both`;
  }

  if (tokenFile !== undefined) {
    if (typeof tokenFile !== 'string' || tokenFile === '') {
      return `target ${target} must give tokenFile as a non-empty string`;
    }

    try {
      readImpToken(tokenFile);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);

      return `target ${target} reads its impd token from a file it cannot use: ${detail}`;
    }

    return { readToken: () => readImpToken(tokenFile) };
  }

  if (tokenEnv === undefined) {
    return { readToken: () => null };
  }

  if (typeof tokenEnv !== 'string' || tokenEnv === '') {
    return `target ${target} must give tokenEnv as a non-empty string`;
  }

  const token = env[tokenEnv];

  if (token === undefined || token === '') {
    return `target ${target} reads its impd token from ${tokenEnv}, which is unset or empty in the daemon's environment`;
  }

  return { readToken: () => token };
}

// impd's imp name rule, a lowercase letter then up to 30 lowercase letters,
// digits or hyphens, with room left for the 20 characters of a host key.
// It holds no `*`, so the prefix never reads as an imp pattern.
const IMP_PREFIX = /^[a-z][a-z0-9-]{0,10}$/u;

function isImpPrefix(value: unknown): value is string {
  return typeof value === 'string' && IMP_PREFIX.test(value);
}

// atc points each session's TMPDIR at its scratch folder and sets its scope
// file, so a target's value would move them for the agent.
const SESSION_SET_NAMES: ReadonlySet<string> = new Set(['TMPDIR', SESSION_ENV_NAMES.scopeFile]);

function parseSessionEnv(id: string, raw: unknown): Record<string, string> | null | string {
  if (raw === undefined) {
    return null;
  }

  const target = JSON.stringify(id);

  if (!isRecord(raw) || Array.isArray(raw)) {
    return `target ${target} must give sessionEnv as an object of variable names`;
  }

  const env: Record<string, string> = {};

  for (const [key, value] of Object.entries(raw)) {
    if (!isEnvName(key)) {
      return `target ${target} sessionEnv.${key} is not a variable name: use capital letters, digits and underscores`;
    }

    if (isReservedEnvName(key) || SESSION_SET_NAMES.has(key)) {
      return `target ${target} sessionEnv.${key} cannot be set: atc or the broker sets or reserves it`;
    }

    if (typeof value !== 'string') {
      return `target ${target} must give sessionEnv.${key} as a string`;
    }

    env[key] = value;
  }

  return env;
}

// impd refuses an imp of less memory.
const MIN_IMP_MEMORY_MIB = 128;

// No upper bound here: impd checks the max against its own limits.
function parseMaxMemoryMib(id: string, raw: unknown, memoryMib: unknown): number | null | string {
  if (raw === undefined) {
    return null;
  }

  const target = JSON.stringify(id);

  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < MIN_IMP_MEMORY_MIB) {
    return `target ${target} must give maxMemoryMib as a whole number of MiB, at least ${MIN_IMP_MEMORY_MIB}`;
  }

  if (typeof memoryMib === 'number' && raw < memoryMib) {
    return `target ${target} must give maxMemoryMib at least as large as its memoryMib`;
  }

  return raw;
}

function parseCloneMirror(id: string, raw: unknown): { socket: string } | null | string {
  if (raw === undefined) {
    return null;
  }

  const target = JSON.stringify(id);

  if (!isRecord(raw) || Array.isArray(raw)) {
    return `target ${target} must give cloneMirror as an object with a socket path`;
  }

  for (const key of Object.keys(raw)) {
    if (key !== 'socket') {
      return `target ${target} cloneMirror.${key} is not an option: cloneMirror takes only socket`;
    }
  }

  const socket = raw['socket'];

  if (typeof socket !== 'string' || !isAbsolute(socket) || socket.includes('\0')) {
    return `target ${target} must give cloneMirror.socket as a non-empty absolute path without a NUL character`;
  }

  return { socket };
}

function pickString(
  options: Readonly<Record<string, unknown>>,
  key: 'image' | 'guestDir' | 'guestATC',
): Partial<Record<typeof key, string>> {
  const value = options[key];

  return typeof value === 'string' && value !== '' ? { [key]: value } : {};
}

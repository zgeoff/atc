import { isRecord } from '@zgeoff/std';

// Remote daemons speak an installed release's protocol, and a configured workspace root would put
// a trial clone among the installed daemon's checkouts. A `~` root would read the throwaway home.
export function buildTrialConfig(text: string | undefined, home: string): string {
  const parsed: unknown = JSON.parse(text ?? '{}');

  if (!isRecord(parsed)) {
    throw new Error('the config file holds no JSON object');
  }

  const { daemons: _, ...rest } = parsed;
  const workspaces = rest['workspaces'];
  const sources = rest['sources'];
  const dirs = rest['dirs'];

  const trial = {
    ...rest,
    ...(isRecord(workspaces) ? { workspaces: dropRoots(workspaces) } : {}),
    ...(isRecord(sources) ? { sources: expandSourceRoots(sources, home) } : {}),
    ...(isRecord(dirs) ? { dirs: expandRoots(dirs, home) } : {}),
  };

  return `${JSON.stringify(trial, null, 2)}\n`;
}

function dropRoots(workspaces: Record<string, unknown>): Record<string, unknown> {
  const { root: _root, targets: _targets, ...rest } = workspaces;

  return rest;
}

function expandSourceRoots(
  sources: Record<string, unknown>,
  home: string,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(sources).map(([id, source]) => [
      id,
      isRecord(source) ? expandRoots(source, home) : source,
    ]),
  );
}

function expandRoots(source: Record<string, unknown>, home: string): Record<string, unknown> {
  if (!Array.isArray(source['roots'])) {
    return source;
  }

  const roots: unknown[] = source['roots'];

  return {
    ...source,
    roots: roots.map((root) => (typeof root === 'string' ? expandHome(root, home) : root)),
  };
}

function expandHome(path: string, home: string): string {
  if (path === '~') {
    return home;
  }

  return path.startsWith('~/') ? `${home}${path.slice(1)}` : path;
}

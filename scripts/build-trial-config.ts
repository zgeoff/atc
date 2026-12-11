import { isRecord } from '@zgeoff/std';

// Remote daemons speak an installed release's protocol, and a configured workspace root would put
// a trial clone among the installed daemon's checkouts. A `~` root would read the throwaway home.
export function buildTrialConfig(text: string | undefined, home: string): string {
  const parsed: unknown = JSON.parse(text ?? '{}');

  if (!isRecord(parsed)) {
    throw new Error('the config file holds no JSON object');
  }

  const { daemons: _, ...rest } = parsed;

  const trial = {
    ...rest,
    ...(isRecord(rest['workspaces']) ? { workspaces: dropRoot(rest['workspaces']) } : {}),
    ...(isRecord(rest['sources']) ? { sources: expandRoots(rest['sources'], home) } : {}),
  };

  return `${JSON.stringify(trial, null, 2)}\n`;
}

function dropRoot(workspaces: Record<string, unknown>): Record<string, unknown> {
  const { root: _, ...rest } = workspaces;

  return rest;
}

function expandRoots(sources: Record<string, unknown>, home: string): Record<string, unknown> {
  const dirs = sources['dirs'];

  if (!isRecord(dirs) || !Array.isArray(dirs['roots'])) {
    return sources;
  }

  const roots: unknown[] = dirs['roots'];

  return {
    ...sources,
    dirs: {
      ...dirs,
      roots: roots.map((root) => (typeof root === 'string' ? expandHome(root, home) : root)),
    },
  };
}

function expandHome(path: string, home: string): string {
  if (path === '~') {
    return home;
  }

  return path.startsWith('~/') ? `${home}${path.slice(1)}` : path;
}

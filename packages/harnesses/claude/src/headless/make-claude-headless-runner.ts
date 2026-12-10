import type { HeadlessRunEvents, HeadlessRunHandle, HeadlessRunner } from '@atc/plugin-api';
import type { ClaudeHeadlessRunRequest } from './build-claude-query-options';

export type ClaudeHeadlessRun = (
  opts: ClaudeHeadlessRunRequest,
  events: HeadlessRunEvents,
) => HeadlessRunHandle;

interface ClaudeHeadlessTarget {
  readonly claudeBin: string;
  readonly permissionMode: string;
  readonly pluginDir: () => string;

  readonly pluginDirs: readonly string[];
  readonly settings?: () => string;

  // The entry's own tool inventory, which a spawn's tools replace.
  readonly tools?: readonly string[] | undefined;
}

export function makeClaudeHeadlessRunner(
  run: ClaudeHeadlessRun,
  target: ClaudeHeadlessTarget,
): HeadlessRunner {
  return (opts, events) => {
    const pluginDirs = [...target.pluginDirs, ...(opts.pluginDirs ?? [])];
    const tools = opts.tools ?? target.tools;

    return run(
      {
        ...opts,
        ...(pluginDirs.length === 0 ? {} : { pluginDirs }),
        ...(tools === undefined ? {} : { tools }),
        claudeBin: target.claudeBin,
        permissionMode: target.permissionMode,
        pluginDir: target.pluginDir(),
        ...(target.settings === undefined ? {} : { settings: target.settings() }),
      },
      events,
    );
  };
}

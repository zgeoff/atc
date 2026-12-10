import type { HeadlessCapability } from '@atc/plugin-api';
import { createClaudeTurnReader } from './create-claude-turn-reader';
import { planClaudeTurn } from './plan-claude-turn';
import type { ClaudeTurnTarget } from './plan-claude-turn';

interface ClaudeHeadlessTarget extends Omit<ClaudeTurnTarget, 'settings' | 'pluginDir'> {
  // Each writes its file on first use, so an adapter that runs no turn writes neither.
  readonly settings: () => string;
  readonly pluginDir: () => string;
}

export function buildClaudeHeadless(target: ClaudeHeadlessTarget): HeadlessCapability {
  return {
    planTurn: (request) =>
      planClaudeTurn(request, {
        ...target,
        settings: target.settings(),
        pluginDir: target.pluginDir(),
      }),
    createTurnReader: createClaudeTurnReader,
  };
}

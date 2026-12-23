import type { SessionID } from '@atcx/contract';
import { AtcError } from '@atcx/contract/light';
import { match } from 'ts-pattern';
import type { DaemonContext, HeldAtcAccess } from '../types';
import { buildScopedContext } from './build-scoped-context';
import { buildSessionSetAccess } from './build-session-set-access';
import { buildTargetForbiddenError } from './build-target-forbidden-error';
import { findGrantedSpawnRefusal } from './find-granted-spawn-refusal';

export function buildGrantedContext(
  ctx: DaemonContext,
  holder: SessionID,
  held: HeldAtcAccess,
  method: string,
): DaemonContext {
  const isInSubtree = (id: SessionID): boolean => ctx.collectSubtree(holder).has(id);
  const isInReach = (id: SessionID): boolean => id === holder || isInSubtree(id);
  const messageParent = held.parent ?? held.spawner;

  const canReach = match(method)
    .with('session.message', () => (id: SessionID) => isInReach(id) || id === messageParent)
    .with('session.kill', 'session.forget', () => isInSubtree)

    // A spawn under a session in reach lands under that session's own parent
    // when it is a sub-session, which is the holder's parent for a
    // sub-session holder, so the spawn's parent check admits that one too.
    .with('session.spawn', () => (id: SessionID) => isInReach(id) || id === held.parent)
    .otherwise(() => isInReach);

  const scoped = buildScopedContext(
    ctx,
    buildSessionSetAccess(held.grant, canReach),
    `session:${holder}`,
  );

  return {
    ...scoped,

    // The daemon looks a pull request up with its own host's GitHub sign-in. It checks worktrees
    // and branches on the session's host, which the holder reaches already.
    updateSessionScope: (id, scope) =>
      scope.pullRequests.length === 0
        ? scoped.updateSessionScope(id, scope)
        : Promise.reject(
            new AtcError(
              'unauthorized',
              `session '${holder}' holds atc access, so it adds no pull requests to a scope; name their branches, or ask the daemon's owner to add them`,
            ),
          ),
    requireGrantedSpawn: (spawn) => {
      const refusal = findGrantedSpawnRefusal(
        {
          id: holder,
          scopes: held.scopes,
          isResumable: (agentSessionID) =>
            ctx
              .collectSessions()
              .some(
                (session) => session.agentSessionID === agentSessionID && isInReach(session.id),
              ),
        },
        spawn,
      );

      if (refusal !== null) {
        throw new AtcError('unauthorized', refusal);
      }
    },
    resolveSpawnTarget: (requested) => {
      if (requested !== undefined && requested !== held.grant.target) {
        throw buildTargetForbiddenError(requested);
      }

      return scoped.resolveSpawnTarget(held.grant.target);
    },
  };
}

import { parseJSONStrings, toAgentID } from '@atc/core';
import type {
  DaemonID,
  GrantScope,
  JsonSchema,
  PermissionMode,
  SessionWorkspace,
  TurnUsage,
} from '@atcx/contract';
import {
  GRANT_SCOPES,
  OUTPUT_SCHEMA_SCHEMA,
  PERMISSION_MODES,
  TURN_USAGE_SCHEMA,
  toAgentSessionID,
  toSessionID,
} from '@atcx/contract';
import { systemClock } from '@zgeoff/std';
import { sql } from 'kysely';
import type { Kysely } from 'kysely';
import { buildFleetWithoutReplacedRows } from '../fleet/build-fleet-without-replaced-rows';
import { findReplacement } from '../fleet/find-replacement';
import type { FleetEntry, FleetStore } from '../fleet/fleet-entry';
import { OWNER_EPOCH } from '../fleet/read-stale-owner';
import { requireCurrentOwnership } from '../fleet/require-current-ownership';
import type { StateStoreSchema } from '../sqlite/state-store-schema';
import { parseWithheldEnv } from '../utils/parse-withheld-env';

export function createFleetStore(db: Kysely<StateStoreSchema>, daemonID: DaemonID): FleetStore {
  return {
    daemonID,

    loadFleet: async () => {
      const rows = await db
        .selectFrom('fleet')

        // A session's ready workspace comes back with its row.
        .leftJoin('workspace_materialization as workspace', (join) =>
          join
            .onRef('workspace.session_id', '=', 'fleet.session_id')
            .on('workspace.phase', '=', 'ready'),
        )
        .where('fleet.session_id', 'in', (eb) =>
          eb.selectFrom('session_owner').select('session_id').where('daemon_id', '=', daemonID),
        )

        // Stored order, which a restore keeps for sessions with no recency.
        .orderBy(sql`fleet.rowid`)
        .select([
          'fleet.session_id',
          'fleet.agent_session_id',
          'fleet.name',
          'fleet.cwd',
          'fleet.pinned',
          'fleet.last_attached',
          'fleet.agent',
          'fleet.exited',
          'fleet.parent_session_id',
          'fleet.prompt',
          'fleet.result',
          'fleet.transcript_path',
          'fleet.model',
          'fleet.effort',
          'fleet.plugin_dirs',
          'fleet.target',
          'fleet.target_identity',
          'workspace.repo_url',
          'workspace.sha',
          'workspace.ref',
          'workspace.materialized_at',
          'workspace.withheld_env',
          'fleet.desired',
          'fleet.host_key',
          'fleet.auth_revision',
          'fleet.agent_home',
          'fleet.suspended',
          'fleet.atc_access',
          'fleet.spawner_session_id',
          'fleet.spawner_principal',
          'fleet.log_agent_session_id',
          'fleet.log_report_taken',
          'fleet.trusted_root',
          'fleet.prior_totals',
          'fleet.mode',
          'fleet.output_schema',
          'fleet.tools',
          'fleet.skills',
          'fleet.permission_mode',
          'fleet.named_by',
          'fleet.crashed',
          sql`(select max(number) from turns where turns.session_id = fleet.session_id)`.as(
            'last_turn',
          ),
          sql`(select group_concat(number) from (select number from turns where turns.session_id = fleet.session_id and state != 'ended' order by number))`.as(
            'open_turns',
          ),
        ])
        .execute();

      const entries: FleetEntry[] = [];

      for (const row of rows) {
        const withheldEnv = parseWithheldEnv(row.withheld_env);

        // A session whose withheld variables cannot be read stays out of the
        // fleet, so its agent never starts with the variables it withheld; its
        // row stays stored, since a fleet write keeps rows it never loaded.
        if (withheldEnv === null) {
          continue;
        }

        entries.push({
          sessionID: toSessionID(row.session_id),
          name: row.name,
          ...(row.named_by === 'user' || row.named_by === 'agent' ? { namedBy: row.named_by } : {}),
          cwd: row.cwd,
          ...(row.crashed === 1 ? { crashed: true as const } : {}),
          ...(row.agent_session_id === null
            ? {}
            : { agentSessionID: toAgentSessionID(row.agent_session_id) }),
          agent: toAgentID(row.agent),
          ...(row.pinned === 0 ? {} : { pinned: true }),
          ...(row.last_attached === null ? {} : { lastAttachedAt: row.last_attached }),
          ...(row.exited === 0 ? {} : { exited: true }),
          ...(row.parent_session_id === null ? {} : { parent: toSessionID(row.parent_session_id) }),
          ...(row.prompt === null ? {} : { prompt: row.prompt }),
          ...(row.result === null ? {} : { result: row.result }),
          ...(row.transcript_path === null ? {} : { transcriptPath: row.transcript_path }),
          ...(row.model === null ? {} : { model: row.model }),
          ...(row.effort === null ? {} : { effort: row.effort }),
          ...buildPluginDirsField(row.plugin_dirs),
          ...(row.target === null ? {} : { target: row.target }),
          ...(row.target_identity === null ? {} : { targetIdentity: row.target_identity }),
          ...buildWorkspaceField(row),
          ...(withheldEnv.length === 0 ? {} : { withheldEnv }),
          ...(row.desired === 'sleep' || row.desired === 'stop' ? { desired: row.desired } : {}),
          ...(row.host_key === null ? {} : { hostKey: toSessionID(row.host_key) }),
          ...(row.auth_revision === null ? {} : { authRevision: row.auth_revision }),
          ...(row.agent_home === null ? {} : { agentHome: row.agent_home }),
          ...(row.suspended === 1 ? { suspended: true } : {}),
          ...buildAtcAccessField(row.atc_access),
          ...(row.spawner_session_id === null
            ? {}
            : { spawner: toSessionID(row.spawner_session_id) }),
          ...(row.spawner_principal === null ? {} : { spawnerPrincipal: row.spawner_principal }),
          ...(row.log_agent_session_id === null
            ? {}
            : { logAgentSessionID: toAgentSessionID(row.log_agent_session_id) }),
          ...(row.log_report_taken === 1 ? { logReportTaken: true as const } : {}),
          ...(row.trusted_root === null ? {} : { trustedRoot: row.trusted_root }),
          ...buildPriorTotalsField(row.prior_totals),
          ...(row.mode === 'headless' ? { mode: 'headless' as const } : {}),
          ...buildOutputSchemaField(row.output_schema),
          ...buildToolsField(row.tools),
          ...buildSkillsField(row.skills),
          ...buildPermissionModeField(row.permission_mode),
          ...buildTurnFields(row.last_turn, row.open_turns),
        });
      }

      return entries;
    },

    writeFleet: async (entries, removed = []) => {
      const kept = buildFleetWithoutReplacedRows(entries);
      const sessionIDs = [...entries.map((entry) => entry.sessionID), ...removed];

      const agentSessionIDs = entries.flatMap((entry) =>
        entry.agentSessionID === undefined ? [] : [entry.agentSessionID],
      );

      const writtenIndex = new Map(entries.map((entry, index) => [entry.sessionID, index]));
      const keptByID = new Map(kept.map((entry) => [entry.sessionID, entry]));

      await db.transaction().execute(async (trx) => {
        await requireCurrentOwnership(
          trx,
          daemonID,
          entries.map((entry) => entry.sessionID),
        );

        const candidates =
          agentSessionIDs.length === 0
            ? []
            : await trx
                .selectFrom('fleet')
                .select(['session_id', 'agent_session_id', 'exited', 'target', 'target_identity'])
                .where('agent_session_id', 'in', agentSessionIDs)
                .execute();

        const replaced = candidates.flatMap((row) => {
          const index = writtenIndex.get(toSessionID(row.session_id));
          const written = index === undefined ? undefined : entries[index];

          const replacement =
            index === undefined || written === undefined
              ? findReplacement(
                  {
                    ...(row.agent_session_id === null
                      ? {}
                      : { agentSessionID: toAgentSessionID(row.agent_session_id) }),
                    exited: row.exited === 1,
                    ...(row.target === null ? {} : { target: row.target }),
                    ...(row.target_identity === null
                      ? {}
                      : { targetIdentity: row.target_identity }),
                  },
                  entries,
                  0,
                )
              : findReplacement(written, entries, index + 1);

          const survivor =
            replacement === undefined ? undefined : keptByID.get(replacement.sessionID);

          return survivor === undefined ? [] : [{ sessionID: row.session_id, survivor }];
        });

        const dropped = [...new Set([...sessionIDs, ...replaced.map((row) => row.sessionID)])];

        if (dropped.length > 0) {
          await trx
            .deleteFrom('fleet')
            .where('session_id', 'in', dropped)
            .where('session_id', 'in', (eb) =>
              eb.selectFrom('session_owner').select('session_id').where('daemon_id', '=', daemonID),
            )
            .execute();

          // A forgotten session's turns go with it, and only from the daemon that owns it.
          if (removed.length > 0) {
            await trx
              .deleteFrom('turns')
              .where('session_id', 'in', removed)
              .where('session_id', 'in', (eb) =>
                eb
                  .selectFrom('session_owner')
                  .select('session_id')
                  .where('daemon_id', '=', daemonID)
                  .where('owner_epoch', '=', OWNER_EPOCH),
              )
              .execute();
          }

          await trx
            .deleteFrom('session_owner')
            .where('daemon_id', '=', daemonID)
            .where('session_id', 'in', dropped)
            .execute();
        }

        const updatedAt = systemClock.now();

        for (const entry of kept) {
          await trx
            .insertInto('fleet')
            .values({
              session_id: entry.sessionID,
              agent_session_id: entry.agentSessionID ?? null,
              name: entry.name,
              cwd: entry.cwd,
              pinned: entry.pinned === true ? 1 : 0,
              last_attached: entry.lastAttachedAt ?? null,
              agent: entry.agent,
              exited: entry.exited === true ? 1 : 0,
              parent_session_id: entry.parent ?? null,
              prompt: entry.prompt ?? null,
              result: entry.result ?? null,
              transcript_path: entry.transcriptPath ?? null,
              model: entry.model ?? null,
              effort: entry.effort ?? null,
              plugin_dirs:
                entry.pluginDirs === undefined || entry.pluginDirs.length === 0
                  ? null
                  : JSON.stringify(entry.pluginDirs),
              target: entry.target ?? null,
              target_identity: entry.targetIdentity ?? null,
              desired: entry.desired ?? null,
              host_key: entry.hostKey ?? null,
              auth_revision: entry.authRevision ?? null,
              agent_home: entry.agentHome ?? null,
              suspended: entry.suspended === true ? 1 : 0,
              atc_access:
                entry.atcAccess === undefined || entry.atcAccess.length === 0
                  ? null
                  : JSON.stringify(entry.atcAccess),
              spawner_session_id: entry.spawner ?? null,
              spawner_principal: entry.spawnerPrincipal ?? null,
              log_agent_session_id: entry.logAgentSessionID ?? null,
              log_report_taken: entry.logReportTaken === true ? 1 : null,
              trusted_root: entry.trustedRoot ?? null,
              prior_totals:
                entry.priorTotals === undefined ? null : JSON.stringify(entry.priorTotals),
              mode: entry.mode ?? null,
              output_schema:
                entry.outputSchema === undefined ? null : JSON.stringify(entry.outputSchema),
              tools: entry.tools === undefined ? null : JSON.stringify(entry.tools),
              skills: entry.skills === undefined ? null : JSON.stringify(entry.skills),
              permission_mode: entry.permissionMode ?? null,
              named_by: entry.namedBy ?? null,
              crashed: entry.crashed === true ? 1 : null,
            })
            .execute();

          await trx
            .insertInto('session_owner')
            .values({
              session_id: entry.sessionID,
              daemon_id: daemonID,
              owner_epoch: OWNER_EPOCH,
              updated_at: updatedAt,
            })
            .execute();
        }

        for (const row of replaced) {
          await trx
            .updateTable('fleet')
            .set({ parent_session_id: row.survivor.parent ?? row.survivor.sessionID })
            .where('parent_session_id', '=', row.sessionID)
            .where('session_id', 'in', (eb) =>
              eb.selectFrom('session_owner').select('session_id').where('daemon_id', '=', daemonID),
            )
            .execute();
        }
      });
    },

    updateFleetEntry: async (sessionID, fields) => {
      const values = {
        ...(fields.result === undefined ? {} : { result: fields.result }),
        ...(fields.transcriptPath === undefined ? {} : { transcript_path: fields.transcriptPath }),
        ...(fields.logAgentSessionID === undefined
          ? {}
          : { log_agent_session_id: fields.logAgentSessionID }),
        ...(fields.logReportTaken === true ? { log_report_taken: 1 } : {}),
      };

      if (Object.keys(values).length === 0) {
        return;
      }

      await db.transaction().execute(async (trx) => {
        await requireCurrentOwnership(trx, daemonID, [sessionID]);

        await trx.updateTable('fleet').set(values).where('session_id', '=', sessionID).execute();
      });
    },

    readAgentSessionHolders: async (agentSessionID) => {
      const rows = await db
        .selectFrom('fleet')
        .select(['session_id', 'host_key'])
        .where((eb) =>
          eb.or([
            eb('agent_session_id', '=', agentSessionID),
            eb('log_agent_session_id', '=', agentSessionID),
          ]),
        )
        .execute();

      return rows.map((row) => ({
        sessionID: toSessionID(row.session_id),
        hostKey: toSessionID(row.host_key ?? row.session_id),
      }));
    },
  };
}

// A session without its plugins still runs, so an unreadable stored list loads none.
function buildPluginDirsField(stored: string | null): { readonly pluginDirs?: string[] } {
  const dirs = stored === null ? null : parseJSONStrings(stored);

  return dirs === null || dirs.length === 0 ? {} : { pluginDirs: dirs };
}

function buildWorkspaceField(
  row: Readonly<{
    repo_url: string | null;
    sha: string | null;
    ref: string | null;
    materialized_at: number | null;
  }>,
): { readonly workspace?: SessionWorkspace } {
  if (row.repo_url === null || row.sha === null || row.materialized_at === null) {
    return {};
  }

  return {
    workspace: {
      repoURL: row.repo_url,
      sha: row.sha,
      ...(row.ref === null ? {} : { ref: row.ref }),
      materializedAt: row.materialized_at,
    },
  };
}

function buildAtcAccessField(stored: string | null): { readonly atcAccess?: GrantScope[] } {
  const scopes = (stored === null ? null : parseJSONStrings(stored)) ?? [];
  const granted = GRANT_SCOPES.filter((scope) => scopes.includes(scope));

  return granted.length === 0 || granted.length !== scopes.length ? {} : { atcAccess: granted };
}

// A session whose stored totals cannot be read reports its next resumed turn's usage whole.
function buildPriorTotalsField(stored: string | null): { readonly priorTotals?: TurnUsage } {
  if (stored === null) {
    return {};
  }

  const parsed = TURN_USAGE_SCHEMA.safeParse(parseJSON(stored));

  return parsed.success ? { priorTotals: parsed.data } : {};
}

function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function buildOutputSchemaField(stored: string | null): { readonly outputSchema?: JsonSchema } {
  if (stored === null) {
    return {};
  }

  const parsed = OUTPUT_SCHEMA_SCHEMA.safeParse(parseJSON(stored));

  return parsed.success ? { outputSchema: parsed.data } : {};
}

function buildToolsField(stored: string | null): { readonly tools?: string[] } {
  const tools = stored === null ? null : parseJSONStrings(stored);

  return tools === null ? {} : { tools };
}

function buildSkillsField(stored: string | null): { readonly skills?: string[] } {
  const skills = stored === null ? null : parseJSONStrings(stored);

  return skills === null ? {} : { skills };
}

function buildPermissionModeField(stored: string | null): {
  readonly permissionMode?: PermissionMode;
} {
  const mode = PERMISSION_MODES.find((candidate) => candidate === stored);

  return mode === undefined ? {} : { permissionMode: mode };
}

// A session's highest turn number, and the turns a restart left unfinished.
// The open turns come as a comma-separated list of numbers, oldest first.
function buildTurnFields(
  lastTurn: unknown,
  openTurns: unknown,
): Pick<FleetEntry, 'lastTurn' | 'openTurns'> {
  if (typeof lastTurn !== 'number') {
    return {};
  }

  return {
    lastTurn,
    ...(typeof openTurns === 'string' ? { openTurns: openTurns.split(',').map(Number) } : {}),
  };
}

import { z } from 'zod';
import { RESTART_RESULT_SCHEMA } from '../hello/restart-result';
import { toAgentSessionID } from '../ids/to-agent-session-id';
import { toMessageID } from '../ids/to-message-id';
import { toSessionID } from '../ids/to-session-id';
import { buildOptionalBoolean } from '../schema/build-optional-boolean';
import { buildOptionalString } from '../schema/build-optional-string';
import { GRANT_SCOPES } from '../sessions/grant-scope';
import { OUTPUT_SCHEMA_SCHEMA } from '../sessions/json-schema';
import { PERMISSION_MODE_SCHEMA } from '../sessions/permission-mode';
import { COMMIT_ID_PATTERN } from '../workspaces/commit-id-pattern';

const EJECT_DEFAULT_PROMPT =
  'Continue the task autonomously. Verify your work as you go and stop when it is complete.';

const SESSION_DEFAULTED = z.object({
  session: buildDefaultedString('').transform(toSessionID),
});

const IDEMPOTENCY_KEY = z
  .string({ error: 'idempotencyKey must be a string' })
  .min(1, 'idempotencyKey must not be empty')
  .max(200, 'idempotencyKey must be at most 200 characters')
  .optional();

const REPLAY_ONLY = z.boolean({ error: 'replayOnly must be a boolean' }).optional();

const CREDENTIAL_REF = z.strictObject({
  kind: z.literal('env'),
  name: z.string().regex(/^[A-Za-z_]\w*$/u, 'a credentialRef names an environment variable'),
});

// git reads any argument that starts with - as an option, even where it expects a url.
const GIT_URL = z
  .string({ error: 'a git workspace requires a url' })
  .min(1, 'a git workspace requires a url')
  .refine((url) => !url.startsWith('-'), 'a git workspace url must not start with -');

// A git workspace's branch or tag, which git must never read as an option.
const GIT_REF = z
  .string()
  .min(1, 'a git workspace ref must not be empty')
  .refine((ref) => !ref.startsWith('-'), 'a git workspace ref must not start with -');

const GIT_SHA = z.string().regex(COMMIT_ID_PATTERN, 'a git workspace sha is a full commit id');

const WORKSPACE_SOURCE = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('path'),
    path: z
      .string({ error: 'a path workspace requires an absolute path' })
      .startsWith('/', 'a path workspace requires an absolute path'),
    allowDirty: z.enum(['refuse', 'warn']).optional(),
  }),
  z
    .strictObject({
      kind: z.literal('git'),
      url: GIT_URL,
      ref: GIT_REF.optional(),
      sha: GIT_SHA.optional(),
      credentialRef: CREDENTIAL_REF.optional(),
    })
    .refine((source) => source.ref !== undefined || source.sha !== undefined, {
      error: 'a git workspace takes a ref, a sha, or both',
    }),
]);

const TARGET = z
  .string({ error: 'target must be a non-empty target id' })
  .min(1, 'target must be a non-empty target id')
  .optional();

const SOURCE_ID = z
  .string({ error: 'source must be a source id' })
  .min(1, 'source must be a source id')
  .max(64, 'source must be a source id');

const SOURCE_TEXT = z
  .string({ error: 'source text must be a string' })
  .max(4096, 'source text must be at most 4096 characters');

const CLIENT_CWD = z
  .string({ error: 'clientCwd must be an absolute path' })
  .startsWith('/', 'clientCwd must be an absolute path')
  .max(4096, 'clientCwd must be at most 4096 characters');

export type SpawnWorkspaceSource = z.infer<typeof WORKSPACE_SOURCE>;

const HELLO_AUTH = z.union([
  z.object({ scheme: z.literal('none') }),
  z.object({ scheme: z.literal('bearer'), token: z.string() }),
]);

const TERMINAL_SIZE_ERROR = 'cols and rows must be whole numbers from 1 to 4096';

export const REQUEST_PARAM_SCHEMAS = {
  // A strict object: a client learns the daemon's features only from the hello answer, so it cannot
  // check a hello field first, and a daemon that dropped an unknown field in silence would leave
  // the client acting on a connection that differs from the one it asked for.
  'daemon.hello': z.strictObject({
    client: buildDefaultedString('unknown client'),

    // The protocol number the client speaks. It stays 16 until the next major release drops it.
    protocol: z.number({ error: 'daemon.hello protocol must be a number' }).optional(),

    // The major version of the client's contract, which the daemon accepts when it equals the
    // major version of its own.
    major: z.number({ error: 'daemon.hello major must be a whole number' }).int().optional(),

    // The bearer token that the TCP check reads. A client sends it with no schema entry of its
    // own, so the strict object lists it.
    auth: HELLO_AUTH.optional(),
    principal: z
      .string({ error: 'daemon.hello principal must be a non-empty string' })
      .min(1, 'daemon.hello principal must be a non-empty string')
      .optional(),

    // A second principal that narrows the connection's events and output to
    // what both principals may see, for the connection's whole life.
    viewer: z
      .string({ error: 'daemon.hello viewer must be a non-empty string' })
      .min(1, 'daemon.hello viewer must be a non-empty string')
      .optional(),

    // The atc session the client runs inside, which a client started in a
    // session's environment sends; absent for a client outside any session.
    session: z.preprocess(
      (input) => (typeof input === 'string' && input !== '' ? input : undefined),
      z.string().transform(toSessionID).optional(),
    ),
  }),
  'daemon.ping': z.object({}),
  'daemon.quit': z.object({}),

  // The file on the daemon's host the backup is written to, replacing any
  // file there.
  'daemon.backup': z.object({
    path: z
      .string({ error: 'daemon.backup path must be an absolute path' })
      .refine((path) => path.startsWith('/'), 'daemon.backup path must be an absolute path'),
  }),
  'daemon.restarted': z.object({ result: RESTART_RESULT_SCHEMA }),

  'workspaces.prune': z.object({
    remove: z.boolean({ error: 'workspaces.prune remove must be a boolean' }).optional(),
  }),
  'session.list': z.object({}),
  'dirs.list': z.object({}),
  'agents.list': z.object({}),

  // One source's candidates for a spawn to the target, under the scope the
  // source defines and filtered by text when it filters.
  'sources.list': z.object({
    source: SOURCE_ID,
    target: TARGET,
    scope: SOURCE_TEXT.min(1, 'scope must be non-empty').optional(),
    text: SOURCE_TEXT.optional(),
  }),

  'sources.interpret': z.object({
    source: SOURCE_ID,
    input: SOURCE_TEXT,
    target: TARGET,
    clientCwd: CLIENT_CWD.optional(),
  }),

  'sources.complete': z.object({
    source: SOURCE_ID,
    input: SOURCE_TEXT,
    target: TARGET,
    clientCwd: CLIENT_CWD.optional(),
  }),

  'git.probe': z
    .object({
      url: GIT_URL,
      ref: GIT_REF.optional(),
      sha: GIT_SHA.optional(),
      credentialRef: CREDENTIAL_REF.optional(),
      target: TARGET,
    })
    .refine((probe) => probe.ref === undefined || probe.sha === undefined, {
      error: 'git.probe takes at most one of ref or sha',
    }),
  'fleet.list': z.object({}),
  'fleet.restore': z.object({
    cols: buildTerminalSize(80),
    rows: buildTerminalSize(24),
  }),
  'session.spawn': z
    .object({
      // The working directory on the target. A spawn with a git workspace may
      // leave it out, and the daemon then picks a directory under the target
      // user's home; every other spawn requires it.
      cwd: z
        .string({ error: 'session.spawn requires a cwd' })
        .min(1, 'session.spawn requires a cwd')
        .optional(),
      name: buildDefaultedString(''),
      prompt: buildDefaultedString(''),
      cols: buildTerminalSize(80),
      rows: buildTerminalSize(24),

      resume: buildDefaultedBooleanOrString(false).transform((value) =>
        typeof value === 'string' ? toAgentSessionID(value) : value,
      ),
      agent: z
        .string({ error: 'session.spawn agent must be a non-empty agent id' })
        .min(1, 'session.spawn agent must be a non-empty agent id')
        .optional(),

      // Per-session overrides; the daemon checks each against what the agent
      // advertises before anything spawns.
      model: z.string({ error: 'session.spawn model must be a string' }).optional(),
      effort: z.string({ error: 'session.spawn effort must be a string' }).optional(),
      pluginDirs: z
        .array(z.string({ error: 'session.spawn pluginDirs must be an array of strings' }), {
          error: 'session.spawn pluginDirs must be an array of strings',
        })
        .max(32, 'session.spawn pluginDirs takes at most 32 folders')
        .optional(),

      idempotencyKey: IDEMPOTENCY_KEY,
      replayOnly: REPLAY_ONLY,

      // Absent runs the session on the daemon's default target; a target the daemon cannot use
      // refuses the spawn.
      target: z
        .string({ error: 'session.spawn target must be a non-empty target id' })
        .min(1, 'session.spawn target must be a non-empty target id')
        .optional(),

      // Where the session's working directory comes from: absent runs the
      // session in cwd as it stands, and a source materializes a clean
      // checkout into cwd first.
      workspace: WORKSPACE_SOURCE.optional(),
      trustClonedWorkspace: z
        .boolean({ error: 'session.spawn trustClonedWorkspace must be a boolean' })
        .optional(),

      // The worktrees, branches, and pull requests the session may touch
      // beyond its own workspace, which the daemon checks entry by entry and
      // refuses as scope_invalid.
      scope: z.unknown().optional(),

      parent: z.preprocess(
        (input) => (typeof input === 'string' && input !== '' ? input : undefined),
        z.string().transform(toSessionID).optional(),
      ),

      // The atc scopes the new session holds over its own sub-sessions and
      // its parent; absent or empty grants it no atc access.
      atcAccess: z
        .array(
          z.enum(GRANT_SCOPES, {
            error: 'session.spawn atcAccess takes read, message, spawn, kill, transcript and widen',
          }),
          {
            error: 'session.spawn atcAccess must be an array of scopes',
          },
        )
        .max(GRANT_SCOPES.length, 'session.spawn atcAccess names each scope once')
        .refine(
          (scopes) => new Set(scopes).size === scopes.length,
          'session.spawn atcAccess names each scope once',
        )
        .optional(),

      // A headless session runs each prompt as one turn with no terminal; its first turn starts
      // with prompt as soon as the session exists.
      mode: z
        .enum(['pty', 'headless'], { error: "session.spawn mode takes 'pty' or 'headless'" })
        .optional(),

      // The schema a headless turn's structured output must match.
      outputSchema: OUTPUT_SCHEMA_SCHEMA.optional(),

      // The whole built-in tool inventory, in the harness's own tool names.
      tools: z
        .array(
          z
            .string({ error: 'session.spawn tools must be an array of tool names' })
            .min(1, 'session.spawn tools must be an array of tool names'),
          { error: 'session.spawn tools must be an array of tool names' },
        )
        .max(128, 'session.spawn tools takes at most 128 tools')
        .optional(),

      // Skill folders, each holding a SKILL.md, which the session gets after its agent's own. A path
      // that ends in /* names every skill in that folder.
      skills: z
        .array(
          z
            .string({ error: 'session.spawn skills must be an array of folder paths' })
            .min(1, 'session.spawn skills must be an array of folder paths'),
          { error: 'session.spawn skills must be an array of folder paths' },
        )
        .max(64, 'session.spawn skills takes at most 64 folders')
        .optional(),

      // Wins over the agent's own permission mode.
      permissionMode: PERMISSION_MODE_SCHEMA.optional(),
    })
    .refine((params) => params.outputSchema === undefined || params.mode === 'headless', {
      error: 'session.spawn takes outputSchema only with mode headless',
    })
    .refine((params) => params.mode !== 'headless' || params.prompt.trim() !== '', {
      error: 'a headless session.spawn requires a prompt',
    }),

  // With stopOnly, a live session stops and an exited one is left in the
  // list as it is, where a kill without it removes an exited session.
  'session.kill': SESSION_DEFAULTED.extend({
    stopOnly: z.boolean({ error: 'session.kill stopOnly must be a boolean' }).optional(),
  }),
  'session.ack': SESSION_DEFAULTED,

  // Without a token, a forget that destroys a host answers with one; the
  // forget that carries it destroys the host.
  'session.forget': SESSION_DEFAULTED.extend({
    confirmToken: z
      .string({ error: 'session.forget confirmToken must be a string' })
      .min(1, 'session.forget confirmToken must not be empty')
      .optional(),

    refusePinned: z.boolean({ error: 'session.forget refusePinned must be a boolean' }).optional(),

    refuseLive: z.boolean({ error: 'session.forget refuseLive must be a boolean' }).optional(),
  }),

  // Owner-only: withdraw the grants of the runtime auth binding on the
  // session's host, or bind that host to its agent's current selection.
  'session.auth.revoke': SESSION_DEFAULTED,
  'session.auth.rebind': SESSION_DEFAULTED,

  // Adds checked entries to a session's published record, refused for the
  // session itself and for any session it is a sub-session of.
  'session.scope.add': SESSION_DEFAULTED.extend({ scope: z.unknown() }),

  'session.update': SESSION_DEFAULTED.extend({
    name: buildOptionalString(),
    pinned: buildOptionalBoolean(),
    parent: z.null({ error: 'session.update parent must be null' }).optional(),
  }),
  'session.attach': SESSION_DEFAULTED.extend({
    cols: buildTerminalSize(80),
    rows: buildTerminalSize(24),
    replay: z.enum(['screen', 'full'], { error: 'replay must be screen or full' }).optional(),
  }),
  'session.detach': SESSION_DEFAULTED,
  'session.watch': SESSION_DEFAULTED,
  'session.input': SESSION_DEFAULTED.extend({
    data: buildDefaultedString(''),
  }),
  'session.submit': SESSION_DEFAULTED.extend({
    text: buildDefaultedString(''),

    idempotencyKey: IDEMPOTENCY_KEY,
    replayOnly: REPLAY_ONLY,
  }),
  'session.resize': SESSION_DEFAULTED.extend({
    cols: buildTerminalSize(0),
    rows: buildTerminalSize(0),
  }).refine((params) => params.cols >= 1 && params.rows >= 1, {
    error: 'session.resize requires positive cols and rows',
  }),
  'session.resumeCommand': SESSION_DEFAULTED,
  'session.screen': SESSION_DEFAULTED,
  'session.menu': SESSION_DEFAULTED,

  'session.choose': SESSION_DEFAULTED.extend({
    menuToken: z
      .string({ error: 'session.choose requires the menuToken of the menu it answers' })
      .min(1, 'session.choose requires the menuToken of the menu it answers'),
    option: z
      .number({ error: 'option must be a number' })
      .int('option must be a whole number')
      .min(1, 'option counts from 1')
      .optional(),
    label: z.string({ error: 'label must be a string' }).optional(),
    key: z.literal('escape', { error: "key takes only 'escape'" }).optional(),
  }).refine(
    (params) =>
      params.key === undefined
        ? params.option !== undefined && params.label !== undefined
        : params.option === undefined,
    { error: "session.choose takes an option with its label, or key 'escape', not both" },
  ),
  'session.eject': SESSION_DEFAULTED.extend({
    prompt: buildDefaultedNonEmptyString(EJECT_DEFAULT_PROMPT),
  }),
  'session.adopt': SESSION_DEFAULTED.extend({
    cols: buildTerminalSize(80),
    rows: buildTerminalSize(24),
  }),
  'permission.respond': z
    .object({
      request: buildDefaultedString(''),
      decision: buildDefaultedString(''),
    })
    .refine((params) => params.request !== '' && params.decision !== '', {
      error: 'permission.respond requires a request and a decision',
    }),
  'session.get': SESSION_DEFAULTED.extend({
    // The turn to answer with; absent answers with the latest.
    turn: z
      .number({ error: 'session.get turn must be a whole number from 1' })
      .int('session.get turn must be a whole number from 1')
      .min(1, 'session.get turn must be a whole number from 1')
      .optional(),
  }),
  'session.read': SESSION_DEFAULTED.extend({
    cursor: buildOptionalCursor(),
    limit: buildDefaultedNumber(50).transform((value) =>
      Math.min(Math.max(Math.trunc(value), 1), 200),
    ),
  }),
  'session.readFull': SESSION_DEFAULTED.extend({
    cursor: buildOptionalCursor(),
    limit: buildDefaultedNumber(50).transform((value) =>
      Math.min(Math.max(Math.trunc(value), 1), 200),
    ),
  }),
  'session.export': SESSION_DEFAULTED.extend({ cursor: buildOptionalCursor() }),
  'events.read': z
    .object({
      cursor: buildOptionalCursor(),

      // `start` reads from the oldest retained event, where no cursor reads the newest.
      from: z.literal('start', { error: "events.read takes from only as 'start'" }).optional(),
      limit: buildDefaultedNumber(50).transform((value) =>
        Math.min(Math.max(Math.trunc(value), 1), 200),
      ),
      waitMs: buildDefaultedWait(),

      // Limits the read to one session's events; absent or empty reads the whole fleet.
      session: z.preprocess(
        (input) => (typeof input === 'string' && input !== '' ? input : undefined),
        z.string().transform(toSessionID).optional(),
      ),
    })
    .refine((params) => params.cursor === undefined || params.from === undefined, {
      error: 'events.read takes a cursor or from, not both',
    }),

  // The sender is never a param: the daemon builds it from the caller.
  'session.message': SESSION_DEFAULTED.extend({
    text: buildDefaultedString(''),

    idempotencyKey: IDEMPOTENCY_KEY,
    replayOnly: REPLAY_ONLY,

    // Only a local program outside every session names itself here, to label its message;
    // the daemon ignores `from` from any other caller.
    from: z.preprocess(
      (input) => (typeof input === 'string' && input.trim() !== '' ? input.trim() : undefined),
      z.string().max(200, 'from must be at most 200 characters').optional(),
    ),

    // false queues no answer notice for the sending session, for a message
    // that needs no answer.
    notice: z.boolean({ error: 'notice must be a boolean' }).optional(),
  }).refine((params) => params.text !== '', { error: 'session.message requires text' }),
  'session.tap': SESSION_DEFAULTED.extend({
    notices: z.boolean().default(false),
  }),
  'message.get': z
    .object({
      message: buildDefaultedString('').transform(toMessageID),
      waitMs: buildDefaultedWait(),
    })
    .refine((params) => params.message !== '', { error: 'message.get requires a message' }),
  'note.get': z
    .object({
      // The cursor that reading the event stream returned with the note's event.
      note: buildDefaultedString(''),
    })
    .refine((params) => params.note !== '', { error: 'note.get requires a note' }),
  'answer.get': z
    .object({
      // The cursor events.read returned with the message-answered event.
      answer: buildDefaultedString(''),
    })
    .refine((params) => params.answer !== '', { error: 'answer.get requires an answer' }),
  'message.ack': SESSION_DEFAULTED.extend({
    message: buildDefaultedString('').transform(toMessageID),
  }).refine((params) => params.message !== '', { error: 'message.ack requires a message' }),
  'notice.ack': SESSION_DEFAULTED.extend({
    message: buildDefaultedString('').transform(toMessageID),
  }).refine((params) => params.message !== '', { error: 'notice.ack requires a message' }),
} as const;

function buildDefaultedString(fallback: string) {
  return z.preprocess(
    (input) => (typeof input === 'string' ? input : undefined),
    z.string().default(fallback),
  );
}

// a fractional size throws only after the process starts, so the schema
// refuses it up front
function buildTerminalSize(fallback: number) {
  return z.preprocess(
    (input) => (typeof input === 'number' ? input : undefined),
    z
      .number({ error: TERMINAL_SIZE_ERROR })
      .int(TERMINAL_SIZE_ERROR)
      .min(1, TERMINAL_SIZE_ERROR)
      .max(4096, TERMINAL_SIZE_ERROR)
      .default(fallback),
  );
}

function buildDefaultedBooleanOrString(fallback: boolean | string) {
  return z.preprocess(
    (input) => (typeof input === 'boolean' || typeof input === 'string' ? input : undefined),
    z.union([z.boolean(), z.string()]).default(fallback),
  );
}

function buildDefaultedNonEmptyString(fallback: string) {
  return z.preprocess(
    (input) => (typeof input === 'string' && input !== '' ? input : undefined),
    z.string().default(fallback),
  );
}

// An empty cursor reads as no cursor, the way a client starting fresh sends it.
function buildOptionalCursor() {
  return z.preprocess(
    (input) => (typeof input === 'string' && input !== '' ? input : undefined),
    z.string().optional(),
  );
}

function buildDefaultedNumber(fallback: number) {
  return z.preprocess(
    (input) => (typeof input === 'number' ? input : undefined),
    z.number().default(fallback),
  );
}

function buildDefaultedWait() {
  return buildDefaultedNumber(0).transform((value) =>
    Math.min(Math.max(Math.trunc(value), 0), 30_000),
  );
}

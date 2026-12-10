import { z } from 'zod';
import { toAgentSessionID } from '../ids/to-agent-session-id';
import { toDaemonID } from '../ids/to-daemon-id';
import { toSessionID } from '../ids/to-session-id';
import { PERMISSION_MODE_SCHEMA } from './permission-mode';
import { SESSION_LIFECYCLE_SCHEMA } from './session-lifecycle';
import { SESSION_WORKSPACE_SCHEMA } from './session-workspace';

const SESSION_HOST_SCHEMA = z.object({
  name: z.string(),

  // the provider's id for this host, which a new host made under the same
  // name never shares; absent while the daemon does not know it
  id: z.string().optional(),

  // the identity issuer of the provider's daemon; absent when that daemon
  // reports none
  issuer: z.string().optional(),
});

const SESSION_PLACE_SCHEMA = z.object({
  // groups sessions: equal keys mean one place, across every daemon that sends them
  key: z.string(),
  label: z.string(),
});

const SESSION_STATUS_RECORD_SCHEMA = z.object({
  // the record's path under the agent's own record, 32 bytes a segment, 8 segments deep
  id: z.string(),
  state: z.enum(['idle', 'working', 'blocked', 'done', 'error']),
  kind: z.enum(['permission', 'question', 'auth']).optional(),
  progress: z.number().int().min(0).max(100).optional(),
  app: z.string().optional(),
  title: z.string().optional(),
  message: z.string().optional(),
});

export const SESSION_DESCRIPTOR_FIELDS_SCHEMA = z.object({
  id: z.string().transform((id) => toSessionID(id)),
  name: z.string(),
  cwd: z.string(),
  state: z.enum(['idle', 'working', 'blocked', 'done', 'error', 'exited']),

  // what a blocked session waits for; absent in every other state, and when the daemon
  // does not know the cause
  kind: z.enum(['permission', 'question', 'auth']).optional(),

  // how far the work has come, as a whole percent; absent when the agent reports none
  progress: z.number().int().min(0).max(100).optional(),
  lastMsg: z.string(),

  // the status records the agent reported under its own, which it sent with an id; absent while
  // it holds none, and each one's text is the agent's own, so a reader treats it as untrusted
  statusRecords: z.array(SESSION_STATUS_RECORD_SCHEMA).readonly().optional(),
  lastDetail: z.string().optional(),

  // the error code of the refusal that left the session with no terminal on restore, set
  // while the last message still shows that refusal; absent when no refusal holds or a later
  // restore attempt may still clear it
  restoreRefusal: z.string().optional(),
  agentSessionID: z
    .string()
    .transform((id) => toAgentSessionID(id))
    .optional(),
  agent: z.string(),
  pinned: z.boolean(),
  lastAttachedAt: z.number(),
  repoRoot: z.string(),
  namedBy: z.enum(['user', 'auto', 'agent']),
  createdAt: z.number(),
  mode: z.enum(['pty', 'headless']),
  alive: z.boolean(),

  // whether this session's agent can run a headless turn, so a client can
  // offer the eject action without knowing which agent it is
  canEject: z.boolean(),

  // the session this one is a sub-session of: it lists under that session
  // and inherits its pin, beside any pin of its own
  parent: z
    .string()
    .transform((id) => toSessionID(id))
    .optional(),

  locator: z.object({
    daemonID: z.string().transform((id) => toDaemonID(id)),
    targetID: z.string(),
  }),

  workspace: SESSION_WORKSPACE_SCHEMA.optional(),

  lifecycle: SESSION_LIFECYCLE_SCHEMA,

  // the model and effort the session runs, from its spawn or its agent's config; each absent
  // when neither sets one and the agent runs its own default
  model: z.string().optional(),
  effort: z.string().optional(),

  // the permission mode the session runs under, from its spawn or its agent's config; absent when
  // neither sets one and the agent reads its own config
  permissionMode: PERMISSION_MODE_SCHEMA.optional(),

  // the plugin folders the spawn asked for, after the ones the agent's
  // config sets; absent when it asked for none
  pluginDirs: z.array(z.string()).readonly().optional(),

  // the VM host the session runs on, as its provider names it; absent for a
  // session with no VM host, such as a local one
  host: SESSION_HOST_SCHEMA.optional(),

  // where the agent runs; absent from a daemon that predates places
  place: SESSION_PLACE_SCHEMA.optional(),

  // whether forgetting this session would delete the machine it runs on: this session's
  // spawn created that machine and the daemon lets its target delete it, which a target
  // changed since the session started refuses; absent from a daemon that predates places
  canDestroyHost: z.boolean().optional(),
});

import type { InferRouterContractInputs, RouterContractClient } from '@orpc/contract';
import { oc } from '@orpc/contract';
import { z } from 'zod';

const FETCH_INPUT_SCHEMA = z.object({
  url: z.string(),
  ref: z.string(),
  sha: z.string().optional(),
});

const CLONE_SOURCE_SCHEMA = z.object({
  ok: z.literal(true),
  url: z.string(),
  sha: z.string(),
  branch: z.string().nullable(),
});

const NO_CLONE_SOURCE_SCHEMA = z.object({ ok: z.literal(false), reason: z.string() });

const FETCH_OUTPUT_SCHEMA = z.discriminatedUnion('ok', [
  CLONE_SOURCE_SCHEMA,
  NO_CLONE_SOURCE_SCHEMA,
]);

export const cloneMirrorContract = {
  fetch: oc.input(FETCH_INPUT_SCHEMA).output(FETCH_OUTPUT_SCHEMA),
};

export type CloneMirrorClient = RouterContractClient<typeof cloneMirrorContract>;

export type CloneMirrorFetchInput = InferRouterContractInputs<typeof cloneMirrorContract>['fetch'];

export type CloneMirrorFetchOutput = Awaited<ReturnType<CloneMirrorClient['fetch']>>;

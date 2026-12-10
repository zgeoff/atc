import type { JsonSchema, TurnEnd } from '@atcx/contract';
import type { PI_THINKING_LEVELS } from './config/constants';
import type { PI_TOOL_NAMES } from './constants';

export type PiToolName = (typeof PI_TOOL_NAMES)[number];

type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];

// The pi host's stdin: one JSON line.
export interface PiTurnInput {
  readonly prompt: string;
  readonly cwd: string;
  readonly model: string;
  readonly thinking: PiThinkingLevel | null;

  // The tools to enable, after the permission mode.
  readonly tools: readonly PiToolName[];

  // Skill folders on the turn's host.
  readonly skills: readonly string[];
  readonly outputSchema: JsonSchema | null;

  // True when the previous turn was stopped, so the run it left is aborted and never resumed.
  readonly abortUnfinished: boolean;
}

// The lines the host prints on stdout, one JSON object each.
export type PiTurnLine =
  | { readonly kind: 'started'; readonly conversation: string }
  | { readonly kind: 'output'; readonly text: string }
  | { readonly kind: 'end'; readonly end: TurnEnd };

// The host's first line on a storage connection.
export interface StorageHello {
  readonly kind: 'pi-storage';
  readonly session: string;
  readonly turn: number;
  readonly token: string;
  readonly piDurable: string;
}

export type StorageHelloAnswer =
  | { readonly kind: 'pi-storage-welcome' }
  | { readonly kind: 'pi-storage-refused'; readonly reason: 'stale_turn' | 'version' };

// A frame's value on a storage connection.
export interface StorageRequest {
  readonly id: number;
  readonly method: string;
  readonly args: readonly unknown[];
}

export type StorageResponse =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly id: number; readonly ok: false; readonly name: string; readonly message: string };

export type EventRecord = Readonly<Record<string, unknown>>;

export interface EventLineState {
  readonly names: Map<string, string>;
  readonly requests: Map<string, string>;
}

export interface EventLineOptions {
  readonly color: boolean;
  readonly width?: number;
}

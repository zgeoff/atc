import type { ProcessIO } from '../cli/process-io';

export interface ConfigMigrateIO extends Pick<ProcessIO, 'print' | 'printError'> {
  readonly printText: (text: string) => void;
}

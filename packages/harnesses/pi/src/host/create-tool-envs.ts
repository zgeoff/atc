import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';

export interface ToolEnvs {
  readonly createEnv: (cwd: string) => ExecutionEnv;

  // Kills every command a tool started that still runs.
  readonly stop: () => Promise<void>;
}

// pi-durable starts each tool command in a process group of its own, so a kill of the host never
// reaches it: the host stops each one itself before it exits.
export function createToolEnvs(): ToolEnvs {
  const envs: NodeExecutionEnv[] = [];

  return {
    createEnv: (cwd) => {
      const env = new NodeExecutionEnv({ cwd });

      envs.push(env);

      return env;
    },

    stop: async () => {
      await Promise.all(envs.map((env) => env.cleanup(BACKGROUND_CONTEXT)));
    },
  };
}

import type { Config } from '@atc/config';
import { getAgentEntry } from '@atc/config/test-utils/get-agent-entry';
import type { GatewayConfig } from '../config/gateway-config';

export function getGatewayConfig(config: Pick<Config, 'agents'>, id: string): GatewayConfig {
  const { kind: _kind, ...entry } = getAgentEntry(config, id);

  if (entry.baseURL === undefined) {
    throw new Error(`the agent '${id}' has no baseURL`);
  }

  return { ...entry, baseURL: entry.baseURL };
}

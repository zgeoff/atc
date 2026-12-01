import { SHIPPED_LEGACY_BROKER_PLACEHOLDERS } from './shipped-execution-plugins';

export function buildShippedDaemonOptions<T extends object>(
  options: T,
): T & { readonly legacyBrokerPlaceholders: readonly string[] } {
  return { ...options, legacyBrokerPlaceholders: SHIPPED_LEGACY_BROKER_PLACEHOLDERS };
}

import { SHIPPED_LEGACY_BROKER_PLACEHOLDERS } from './shipped-legacy-broker-placeholders';

export function buildShippedDaemonOptions<T extends object>(
  options: T,
): T & { readonly legacyBrokerPlaceholders: readonly string[] } {
  return { ...options, legacyBrokerPlaceholders: SHIPPED_LEGACY_BROKER_PLACEHOLDERS };
}

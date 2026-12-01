import { IMP_LEGACY_BROKER_PLACEHOLDERS } from '@atc/execution-imp/imp-legacy-broker-placeholders';

// atc reads config before any plugin loads, so the list comes from a light entry of each plugin's
// package, never from the plugin definition.
export const SHIPPED_LEGACY_BROKER_PLACEHOLDERS: readonly string[] = [
  ...IMP_LEGACY_BROKER_PLACEHOLDERS,
];

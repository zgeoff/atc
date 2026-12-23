import type { ContractChange } from './collect-contract-changes';

export interface InputFieldLists {
  // Each input field that changes behaviour, with the feature a daemon must list.
  readonly features: Readonly<Record<string, Readonly<Record<string, string>>>>;

  // Each input field that changes no behaviour, with the reason.
  readonly harmless: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface BreakMarks {
  // A commit or the pull request title marks a breaking change for release-please.
  readonly isBreakingMarked: boolean;

  // The contract major is higher than the last full release's.
  readonly isMajorRaised: boolean;
}

const FLEET_PREFIX = /^fleet(?:-local)?:/u;

// A mirror service takes no hello, so no contract major reaches it.
const MIRROR_PREFIX = 'clone-mirror:';

export function pickContractCompatFailures(
  changes: readonly ContractChange[],
  lists: InputFieldLists,
  marks: BreakMarks,
): string[] {
  const failures: string[] = [];

  for (const change of changes) {
    const where = change.path === '' ? change.method : `${change.method} ${change.path}`;

    if (change.kind === 'breaking') {
      const isMirror = change.method.startsWith(MIRROR_PREFIX);

      if (isMirror && !marks.isBreakingMarked) {
        failures.push(`${where}: ${change.message}; keep the old shape, or mark the title with !`);
      }

      if (!isMirror && !marks.isMajorRaised) {
        failures.push(
          `${where}: ${change.message}; keep the old shape, or raise CONTRACT_MAJOR by one in packages/contract/src/light/contract-major.ts`,
        );
      }

      continue;
    }

    // A fleet procedure passes its field on to the daemon procedure of the same name, whose client
    // connection checks the daemon's features before it sends the field.
    const daemonMethod = change.method.replace(FLEET_PREFIX, '');

    const isListed =
      lists.features[daemonMethod]?.[change.path] !== undefined ||
      (lists.harmless[change.method]?.[change.path] ?? '') !== '';

    if (!isListed) {
      failures.push(
        `${where}: a new input field with neither a FEATURE_INPUT_FIELDS entry nor a harmless-field entry`,
      );
    }
  }

  return failures;
}

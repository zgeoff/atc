import type { LogFileEntry } from './parse-log-listing';

// The main log among the files that match a session's id: one of the larger, so a session that
// the agent copied to another folder reads from the copy that holds the most. Ties go to the name
// that sorts first, so two reads agree.
export function pickMainLog(candidates: readonly LogFileEntry[]): LogFileEntry | null {
  const [first] = candidates.toSorted(
    (left, right) => right.size - left.size || left.name.localeCompare(right.name),
  );

  return first ?? null;
}

import { basename } from 'node:path';
import { findFuzzyScore } from '../terminal/find-fuzzy-score';

export interface FilterRow<TValue> {
  readonly value: TValue;

  // the text the row is drawn as, which can carry notes the filter does not match
  readonly shown: string;
  readonly matchTexts: readonly string[];
}

export interface FilteredList<TValue> {
  readonly rows: readonly FilterRow<TValue>[];
  readonly selected: number;

  // the row Enter takes, always the row at `selected`
  readonly picked: FilterRow<TValue> | null;
}

interface FilteredListParams<TValue> {
  readonly rows: readonly FilterRow<TValue>[];
  readonly filter: string;
  readonly selected: number;
}

export function buildFilteredList<TValue>(
  params: FilteredListParams<TValue>,
): FilteredList<TValue> {
  const rows = rankRows(params.rows, params.filter.trim());
  const selected = rows.length === 0 ? -1 : Math.max(0, Math.min(params.selected, rows.length - 1));

  return { rows, selected, picked: rows[selected] ?? null };
}

function rankRows<TValue>(
  rows: readonly FilterRow<TValue>[],
  filter: string,
): readonly FilterRow<TValue>[] {
  if (filter === '') {
    return rows;
  }

  return rows
    .flatMap((row) => {
      const score = findRowScore(row.matchTexts, filter);

      return score === null ? [] : [{ row, score }];
    })
    .toSorted((left, right) => right.score - left.score)
    .map((scored) => scored.row);
}

const BASENAME_BONUS = 100;

function findRowScore(matchTexts: readonly string[], filter: string): number | null {
  // An exact match, case included, goes before every fuzzy score.
  if (matchTexts.includes(filter)) {
    return Number.MAX_SAFE_INTEGER;
  }

  const scores = matchTexts.flatMap((text) => {
    const baseScore = findFuzzyScore(basename(text), filter);

    if (baseScore !== null) {
      return [baseScore + BASENAME_BONUS];
    }

    const pathScore = findFuzzyScore(text, filter);

    return pathScore === null ? [] : [pathScore];
  });

  return scores.length === 0 ? null : Math.max(...scores);
}

import { basename } from 'node:path';
import { formatHomePath } from '@atc/core';
import { resolveHomeDir } from '@atcx/contract/light';

export function formatDir(directory: string): string {
  return formatHomePath(directory, resolveHomeDir());
}

export function formatDirName(directory: string): string {
  return basename(directory);
}

const SEPARATORS = new Set(['/', '-', '_', '.', ' ']);

export function findFuzzyScore(candidate: string, filter: string): number | null {
  const hay = candidate.toLowerCase();
  const needle = filter.toLowerCase();
  let score = 0;
  let pos = 0;
  let prevHit = -2;

  for (const ch of needle) {
    const hit = hay.indexOf(ch, pos);

    if (hit === -1) {
      return null;
    }

    score += 1;

    if (hit === prevHit + 1) {
      score += 2;
    }

    const before = hay[hit - 1];

    if (hit === 0 || (before !== undefined && SEPARATORS.has(before))) {
      score += 2;
    }

    prevHit = hit;
    pos = hit + 1;
  }

  return score;
}

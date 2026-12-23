import { expect, test } from 'bun:test';
import { formatConfigMigration } from './format-config-migration';

test('it formats a written migration with each rename, the backup and what was left out', () => {
  expect(
    formatConfigMigration({
      renames: [
        { from: 'claudeBin', to: 'agents.claude.bin' },
        { from: 'resumeInterruptedTurns', to: null },
      ],
      leftOut: ['gateways.tern is left out: it has no baseURL'],
      write: { kind: 'written', backup: '/c.json.bak-0123456789ab' },
    }),
  ).toStrictEqual([
    'config.json is updated to the current setting names: claudeBin is now agents.claude.bin, resumeInterruptedTurns is dropped; the old file is kept at /c.json.bak-0123456789ab',
    'gateways.tern is left out: it has no baseURL',
  ]);
});

test('it formats a write that failed with its cause, each rename and what was left out', () => {
  expect(
    formatConfigMigration({
      renames: [{ from: 'dirs', to: 'sources.dirs' }],
      leftOut: ['dirs.depth is left out: sources.dirs holds only roots'],
      write: { kind: 'failed', cause: 'EROFS' },
    }),
  ).toStrictEqual([
    'config.json uses old setting names, and atc reads them as the current ones because it cannot update the file (EROFS): dirs is now sources.dirs',
    'dirs.depth is left out: sources.dirs holds only roots',
  ]);
});

test.each<[string, { readonly kind: 'rewritten' | 'superseded' } | null]>([
  ['a repeat of a write that was reported', { kind: 'rewritten' }],
  ['a file that changed under it', { kind: 'superseded' }],
  ['a migration that was not to be written', null],
])('it formats no line for %s', (_label, write) => {
  expect(
    formatConfigMigration({
      renames: [{ from: 'claudeBin', to: 'agents.claude.bin' }],
      leftOut: ['gateways.tern is left out: it has no baseURL'],
      write,
    }),
  ).toStrictEqual([]);
});

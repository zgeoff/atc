import { expect, test } from 'bun:test';
import { buildGrantRemoveArgv } from './build-grant-remove-argv';

test.each([
  {
    given: ['auth', 'grant', 'remove', '-wabv'],
    built: ['auth', 'grant', 'remove', '--', '-wabv'],
  },
  {
    given: ['auth', 'grant', 'remove', '-ab'],
    built: ['auth', 'grant', 'remove', '--', '-ab'],
  },
  {
    given: ['auth', 'grant', 'remove', '-wabv', '--help'],
    built: ['auth', 'grant', 'remove', '--help', '--', '-wabv'],
  },
  {
    given: ['auth', 'grant', 'remove', '-wabv', 'grant-1', '-wabh'],
    built: ['auth', 'grant', 'remove', 'grant-1', '--', '-wabv', '-wabh'],
  },
  {
    given: ['auth', 'grant', 'remove', '-wabv', '--', '--a_b'],
    built: ['auth', 'grant', 'remove', '--', '-wabv', '--a_b'],
  },
  {
    given: ['--daemon=box', 'auth', 'grant', 'remove', '-wabv'],
    built: ['--daemon=box', 'auth', 'grant', 'remove', '--', '-wabv'],
  },
  {
    given: ['--daemon', 'box', 'auth', 'grant', 'remove', '-wabv'],
    built: ['--daemon', 'box', 'auth', 'grant', 'remove', '--', '-wabv'],
  },
])('it puts the grant IDs that start with a dash after -- in $given', (row) => {
  expect(buildGrantRemoveArgv(row.given)).toStrictEqual(row.built);
});

test.each([
  { argv: [] },
  { argv: ['auth', 'grant', 'remove'] },
  { argv: ['auth', 'grant', 'remove', 'grant-1'] },
  { argv: ['auth', 'grant', 'remove', '-h'] },
  { argv: ['auth', 'grant', 'remove', '-v'] },
  { argv: ['auth', 'grant', 'remove', '-'] },
  { argv: ['auth', 'grant', 'remove', '--help'] },
  { argv: ['auth', 'grant', 'remove', '--a_b'] },
  { argv: ['auth', 'grant', 'remove', '--', '-wabv'] },
  { argv: ['auth', 'grant', 'list', '-wabv'] },
  { argv: ['auth', 'client', 'remove', '-wabv'] },
  { argv: ['send', 'auth', 'grant', 'remove', '-wabv'] },
  { argv: ['--daemon', 'box', 'send', '--key', 'auth', 'grant', 'remove', '-wabv'] },
])('it leaves $argv as it is', (row) => {
  expect(buildGrantRemoveArgv(row.argv)).toStrictEqual(row.argv);
});

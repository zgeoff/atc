import { expect, test } from 'bun:test';
import { migrateRemovedKeys } from './migrate-removed-keys';

test('it drops a key atc stopped reading and reports it without its value', () => {
  expect(
    migrateRemovedKeys({ agents: {}, resumeInterruptedTurns: true, leader: 'ctrl-a' }),
  ).toStrictEqual({
    kind: 'migrated',
    config: { agents: {}, leader: 'ctrl-a' },
    renames: [{ from: 'resumeInterruptedTurns', to: null }],
    leftOut: [],
  });
});

test('it leaves a file without a removed key unchanged, an unknown key included', () => {
  const config = { leader: 'ctrl-a', walrus: 1 };

  expect(migrateRemovedKeys(config)).toStrictEqual({
    kind: 'migrated',
    config,
    renames: [],
    leftOut: [],
  });
});

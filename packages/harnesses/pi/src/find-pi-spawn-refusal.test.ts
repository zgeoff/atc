import { expect, test } from 'bun:test';
import { findPiSpawnRefusal } from './find-pi-spawn-refusal';

test('it lets the entry spawn when no overrides are asked about', () => {
  expect(findPiSpawnRefusal(undefined)).toBeNull();
});

test('it takes a model from a provider pi can reach with a key', () => {
  expect(findPiSpawnRefusal({ model: 'anthropic/claude-opus-5-5' })).toBeNull();
});

test.each([
  ['no model', {}, 'bad_args'],
  ['a model with no provider', { model: 'claude-opus-5-5' }, 'bad_args'],
  ['a ChatGPT plan model', { model: 'openai-codex/gpt-test' }, 'unsupported_operation'],
] as const)('it refuses a spawn with %s', (_label, overrides, code) => {
  expect(findPiSpawnRefusal(overrides)).toMatchObject({ code });
});

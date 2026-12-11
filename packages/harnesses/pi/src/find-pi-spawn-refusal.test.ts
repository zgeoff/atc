import { expect, test } from 'bun:test';
import { findPiSpawnRefusal } from './find-pi-spawn-refusal';

test('it lets the entry spawn when no overrides are asked about', () => {
  expect(findPiSpawnRefusal({ id: 'pi' }, undefined)).toBeNull();
});

test('it takes a model from a provider pi can reach with a key', () => {
  expect(findPiSpawnRefusal({ id: 'pi' }, { model: 'anthropic/claude-opus-5-5' })).toBeNull();
});

test.each([
  ['no model', {}, 'bad_args'],
  ['a model with no provider', { model: 'claude-opus-5-5' }, 'bad_args'],
  ['a ChatGPT plan model', { model: 'openai-codex/gpt-test' }, 'unsupported_operation'],
] as const)('it refuses a spawn with %s', (_label, overrides, code) => {
  expect(findPiSpawnRefusal({ id: 'pi' }, overrides)).toMatchObject({ code });
});

test.each([
  ['the entry', undefined],
  ['a spawn', { model: 'anthropic/claude-opus-5-5' }],
])('it refuses %s of an entry whose key comes only from a broker', (_label, overrides) => {
  const entry = { id: 'pi', auth: { profiles: ['claude'], placeholderEnv: {} } };

  expect(findPiSpawnRefusal(entry, overrides)).toMatchObject({
    code: 'auth_target_unsupported',
  });
});

test('it lets an entry with auth spawn when it also sets apiKeyHelper', () => {
  const entry = {
    id: 'pi',
    auth: { profiles: ['claude'], placeholderEnv: {} },
    apiKeyHelper: 'notes-key',
  };

  expect(findPiSpawnRefusal(entry, { model: 'anthropic/claude-opus-5-5' })).toBeNull();
});

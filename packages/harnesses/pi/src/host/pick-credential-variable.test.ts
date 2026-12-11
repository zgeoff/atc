import { expect, test } from 'bun:test';
import { pickCredentialVariable } from './pick-credential-variable';

test.each([
  ['anthropic/claude-opus-5-5', 'sk-ant-oat01-example', 'ANTHROPIC_OAUTH_TOKEN'],
  ['anthropic/claude-opus-5-5', 'sk-ant-api03-example', 'ANTHROPIC_API_KEY'],
  ['openai/gpt-test', 'sk-proj-example', 'OPENAI_API_KEY'],
  ['google/gemini-test', 'example', null],
])('it picks the variable for model %s and value %s', (model, value, variable) => {
  expect(pickCredentialVariable(model, value)).toBe(variable);
});

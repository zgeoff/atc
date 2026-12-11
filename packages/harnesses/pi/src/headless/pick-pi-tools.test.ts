import { expect, test } from 'bun:test';
import { pickPiTools } from './pick-pi-tools';

test.each([
  ['no mode', undefined, undefined, ['read', 'write', 'edit', 'bash']],
  ['dontAsk', 'dontAsk', undefined, ['read', 'write', 'edit', 'bash']],
  ['bypassPermissions', 'bypassPermissions', ['bash', 'read'], ['read', 'bash']],
  ['plan', 'plan', undefined, ['read']],
  ['plan with no read tool', 'plan', ['bash'], ['read']],
  ['plan with no tools', 'plan', [], ['read']],
] as const)('it enables the tools that %s allows', (_label, mode, tools, enabled) => {
  expect(pickPiTools(mode, tools)).toStrictEqual(enabled);
});

test.each(['default', 'acceptEdits', 'auto'] as const)(
  'it refuses permission mode %s, which asks before an edit',
  (mode) => {
    expect(() => pickPiTools(mode, undefined)).toThrow(
      expect.objectContaining({ code: 'unsupported_operation' }),
    );
  },
);

test('it refuses a tool pi does not have', () => {
  expect(() => pickPiTools(undefined, ['read', 'web_search'])).toThrow(
    expect.objectContaining({ code: 'unsupported_operation' }),
  );
});

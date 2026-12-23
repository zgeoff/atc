import { expect, test } from 'bun:test';
import { formatScopeRemedy } from './format-scope-remedy';

test('it tells a service client to have its scope list changed', () => {
  const remedy = formatScopeRemedy({ id: 'service:ci-runner', name: 'ci-runner' }, ['widen']);

  expect(remedy).toBe(
    "ask the owner to add widen to this client's scopes in the service token file",
  );
});

test('it tells a connector to be approved again, naming each missing scope once', () => {
  const remedy = formatScopeRemedy({ id: 'k3f9', name: 'Orchard' }, ['kill', 'widen', 'kill']);

  expect(remedy).toBe('ask the owner to approve this connector again with kill, widen ticked');
});

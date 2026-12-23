import { expect, test } from 'bun:test';
import { github } from './github';

test('it answers a request to api.github.com from the seeded records', async () => {
  github.repos.seed({ fullName: 'acme/kiln' });

  const response = await fetch('https://api.github.com/repos/acme/kiln');

  expect({ status: response.status, body: await response.json() }).toMatchObject({
    status: 200,
    body: { full_name: 'acme/kiln' },
  });
});

test.each(['first', 'second'])('it holds no record from another test, on the %s run', () => {
  const before = github.repos.list();

  github.repos.seed({ fullName: 'acme/glaze' });

  expect(before).toStrictEqual([]);
});

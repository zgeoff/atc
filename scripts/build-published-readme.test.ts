import { expect, test } from 'bun:test';
import { buildPublishedReadme } from './build-published-readme';

test('it points a relative link at the file in the repository at the release', () => {
  expect(
    buildPublishedReadme(
      'The [agent guide](../../docs/guides/configuration/agents.md) shows how to add a profile.\n',
      'https://github.com/zgeoff/atc/blob/%40zgeoff%2Fatc%407.3.0',
      'packages/contract',
    ),
  ).toBe(
    'The [agent guide](https://github.com/zgeoff/atc/blob/%40zgeoff%2Fatc%407.3.0/docs/guides/configuration/agents.md) shows how to add a profile.\n',
  );
});

test('it points a relative link in an HTML header at the file in the repository', () => {
  expect(
    buildPublishedReadme(
      '<a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue"></a>\n',
      'https://github.com/zgeoff/atc/blob/main',
      'packages/contract',
    ),
  ).toBe(
    '<a href="https://github.com/zgeoff/atc/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue"></a>\n',
  );
});

test('it keeps a link to the section of a file', () => {
  expect(
    buildPublishedReadme(
      '[versions](../../docs/architecture/protocol/protocol.md#versions)\n',
      'https://github.com/zgeoff/atc/blob/main',
      'packages/contract',
    ),
  ).toBe(
    '[versions](https://github.com/zgeoff/atc/blob/main/docs/architecture/protocol/protocol.md#versions)\n',
  );
});

test.each([
  ['a web link', '[npm](https://www.npmjs.com/package/@atcx/contract)\n'],
  ['a mail link', '[mail](mailto:atc@example.com)\n'],
  ['an anchor in the README', '[usage](#usage)\n'],
  ['an HTML link to the web', '<a href="https://www.npmjs.com/package/@atcx/contract">npm</a>\n'],
  ['a link out of the repository', '[outside](../../../elsewhere.md)\n'],
])('it leaves %s as it is', (_label, markdown) => {
  expect(
    buildPublishedReadme(markdown, 'https://github.com/zgeoff/atc/blob/main', 'packages/contract'),
  ).toBe(markdown);
});

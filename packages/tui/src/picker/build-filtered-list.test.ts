import { expect, test } from 'bun:test';
import { buildFilteredList } from './build-filtered-list';

test.each<[string, string, readonly string[], readonly string[]]>([
  ['an empty filter', '', ['pear', 'apple', 'plum'], ['pear', 'apple', 'plum']],
  ['a blank filter', '  ', ['pear', 'apple'], ['pear', 'apple']],
  ['a filter with space around it', ' plum ', ['pear', 'plum'], ['plum']],
  ['a filter nothing matches', 'zz', ['pear', 'plum'], []],
  ['equal scores', 'p', ['plum', 'pear'], ['plum', 'pear']],
  ['a better match listed later', 'mb', ['maberry', 'music-bot'], ['music-bot', 'maberry']],
  [
    'a basename match listed after a path match',
    'vers',
    ['/srv/vers/packages/api', '/srv/vers'],
    ['/srv/vers', '/srv/vers/packages/api'],
  ],
  ['an exact match listed later', 'main', ['x/main', 'main'], ['main', 'x/main']],
  ['an exact match in another case', 'Main', ['main', 'Main'], ['Main', 'main']],
  ['equal labels', 'al', ['alder', 'alder'], ['alder', 'alder']],
])('#buildFilteredList orders the rows for %s', (_case, filter, texts, shown) => {
  const list = buildFilteredList({
    rows: texts.map((text, value) => ({ value, shown: text, matchTexts: [text] })),
    filter,
    selected: 0,
  });

  expect(list.rows.map((row) => row.shown)).toStrictEqual([...shown]);
});

test.each<[string, number, number, string | null]>([
  ['', 1, 1, 'pear'],
  ['', 7, 2, 'quince'],
  ['', -1, 0, 'plum'],
  ['qu', 2, 0, 'quince'],
  ['zz', 1, -1, null],
])(
  '#buildFilteredList picks the row at the clamped selection for the filter %j from %d',
  (filter, selected, clamped, picked) => {
    const list = buildFilteredList({
      rows: ['plum', 'pear', 'quince'].map((text) => ({
        value: text,
        shown: text,
        matchTexts: [text],
      })),
      filter,
      selected,
    });

    expect([list.selected, list.picked?.value ?? null]).toStrictEqual([clamped, picked]);
  },
);

test.each<[string, readonly string[]]>([
  ['Orchard', ['first']],
  ['orc-1', ['first']],
  ['grove', ['second']],
  ['r', ['second', 'first']],
])('#buildFilteredList matches %j against every match text of a row', (filter, values) => {
  const list = buildFilteredList({
    rows: [
      { value: 'first', shown: 'Orchard  note-zz', matchTexts: ['Orchard', 'orc-1'] },
      { value: 'second', shown: 'Grove', matchTexts: ['Grove', 'rv'] },
    ],
    filter,
    selected: 0,
  });

  expect(list.rows.map((row) => row.value)).toStrictEqual([...values]);
});

test('#buildFilteredList leaves the drawn text out of the match', () => {
  const list = buildFilteredList({
    rows: [{ value: 'main', shown: 'main  1234567', matchTexts: ['main'] }],
    filter: '1234',
    selected: 0,
  });

  expect(list).toStrictEqual({ rows: [], selected: -1, picked: null });
});

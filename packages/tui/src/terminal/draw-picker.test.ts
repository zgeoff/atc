import { expect, test } from 'bun:test';
import { KEYS } from '@atc/core/test-utils/keys';
import { buildStubTerminal } from '../test-utils/build-stub-terminal';
import { drawPicker } from './draw-picker';
import { buildTextField } from './key';
import { measureWidth } from './measure-width';
import { buildVimState } from './text-field';

test('#drawPicker scrolls to the selected row without highlighting it when highlighted is false', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: workspace',
      items: Array.from({ length: 14 }, (_, index) => `crate-${index + 1}`),
      selected: 12,
      highlighted: false,
      input: { value: '~/crates/', caret: 9, scroll: 0 },
      hint: '⏎ select · esc back',
    },
    terminal.write,
  );

  const text = terminal.getText();

  const contentRows = text
    .replaceAll(KEYS.esc, '')
    .split(/\[[0-9;]+H/u)
    .map((row) => row.replaceAll(/\[[0-9;?]*[A-Za-z]/gu, '').trim())
    .filter((row) => row.startsWith('│'))
    .map((row) => row.slice(1, -1).trim());

  expect([contentRows.slice(0, 2), text.includes(`${KEYS.esc}[7m`)]).toStrictEqual([
    ['↑ 5 more', 'crate-6'],
    false,
  ]);
});

test('#drawPicker scrolls to a selection past the tenth item and counts the items above it', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: agent',
      items: Array.from({ length: 14 }, (_, index) => `agent-${index + 1}`),
      selected: 12,
      input: { value: '', caret: 0, scroll: 0 },
      hint: '⏎ pick · esc cancel',
    },
    terminal.write,
  );

  const contentRows = terminal
    .getText()
    .replaceAll(KEYS.esc, '')
    .split(/\[[0-9;]+H/u)
    .map((row) => row.replaceAll(/\[[0-9;?]*[A-Za-z]/gu, '').trim())
    .filter((row) => row.startsWith('│'))
    .map((row) => row.slice(1, -1).trim());

  expect(contentRows).toStrictEqual([
    '↑ 5 more',
    'agent-6',
    'agent-7',
    'agent-8',
    'agent-9',
    'agent-10',
    'agent-11',
    'agent-12',
    'agent-13',
    'agent-14',
    '> █',
    '⏎ pick · esc cancel',
  ]);
});

test('#drawPicker keeps both counts and the selection inside ten rows mid-list', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: repository',
      items: Array.from({ length: 20 }, (_, index) => `acme/tool-${index + 1}`),
      selected: 11,
      input: { value: '', caret: 0, scroll: 0 },
      hint: '⏎ pick · esc cancel',
    },
    terminal.write,
  );

  const contentRows = terminal
    .getText()
    .replaceAll(KEYS.esc, '')
    .split(/\[[0-9;]+H/u)
    .map((row) => row.replaceAll(/\[[0-9;?]*[A-Za-z]/gu, '').trim())
    .filter((row) => row.startsWith('│'))
    .map((row) => row.slice(1, -1).trim());

  expect(contentRows).toStrictEqual([
    '↑ 4 more',
    'acme/tool-5',
    'acme/tool-6',
    'acme/tool-7',
    'acme/tool-8',
    'acme/tool-9',
    'acme/tool-10',
    'acme/tool-11',
    'acme/tool-12',
    '↓ 8 more',
    '> █',
    '⏎ pick · esc cancel',
  ]);
});

test('#drawPicker draws every item and no count when ten items fit', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: agent',
      items: Array.from({ length: 10 }, (_, index) => `agent-${index + 1}`),
      selected: 9,
      input: { value: '', caret: 0, scroll: 0 },
      hint: '⏎ pick · esc cancel',
    },
    terminal.write,
  );

  const contentRows = terminal
    .getText()
    .replaceAll(KEYS.esc, '')
    .split(/\[[0-9;]+H/u)
    .map((row) => row.replaceAll(/\[[0-9;?]*[A-Za-z]/gu, '').trim())
    .filter((row) => row.startsWith('│'))
    .map((row) => row.slice(1, -1).trim());

  expect(contentRows).toStrictEqual([
    'agent-1',
    'agent-2',
    'agent-3',
    'agent-4',
    'agent-5',
    'agent-6',
    'agent-7',
    'agent-8',
    'agent-9',
    'agent-10',
    '> █',
    '⏎ pick · esc cancel',
  ]);
});

test('#drawPicker marks the character under a caret inside the text', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: initial prompt',
      items: [],
      selected: -1,
      input: { value: 'fix bug', caret: 4, scroll: 0 },
      hint: '⏎ spawn · esc back',
    },
    terminal.write,
  );

  expect(terminal.getText()).toContain(`> fix ${KEYS.esc}[7;93mb${KEYS.esc}[0mug`);
});

test('#drawPicker styles both units of a character outside the BMP under the caret', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: initial prompt',
      items: [],
      selected: -1,
      input: { value: 'a😀b', caret: 1, scroll: 0 },
      hint: '⏎ spawn · esc back',
    },
    terminal.write,
  );

  expect(terminal.getText()).toContain(`> a${KEYS.esc}[7;93m😀${KEYS.esc}[0mb`);
});

test('#drawPicker shows the start of a long text when the caret sits at its start', () => {
  const terminal = buildStubTerminal();
  const input = `start ${'x'.repeat(200)} end`;

  drawPicker(
    {
      title: 'spawn: initial prompt',
      items: [],
      selected: -1,
      input: { value: input, caret: 0, scroll: 0 },
      hint: '⏎ spawn · esc back',
    },
    terminal.write,
  );

  expect(terminal.getText()).toContain(`> ${KEYS.esc}[7;93ms${KEYS.esc}[0mtart xxx`);
});

test('#drawPicker draws a long text from the field scroll with the caret inside the box', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: initial prompt',
      items: [],
      selected: -1,
      input: { value: `${'a'.repeat(100)}Z${'b'.repeat(100)}`, caret: 100, scroll: 95 },
      hint: '⏎ spawn · esc back',
    },
    terminal.write,
  );

  expect(terminal.getText()).toMatch(
    new RegExp(`> …aaaaa${KEYS.esc}\\[7;93mZ${KEYS.esc}\\[0mb+… `, 'u'),
  );
});

test.each([
  [
    'the end of the window',
    { value: `${'a'.repeat(66)}😀${'b'.repeat(100)}`, caret: 0, scroll: 0 },
    /a{65} … /u,
  ],
  [
    'the start of the window',
    { value: `${'a'.repeat(100)}😀${'b'.repeat(66)}`, caret: 168, scroll: 168 },
    /> … b{66}/u,
  ],
])('#drawPicker draws a space for an emoji cut at %s', (_where, input, row) => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: name',
      items: [],
      selected: -1,
      input,
      hint: '⏎ next · esc back',
    },
    terminal.write,
  );

  expect(terminal.getText()).toMatch(row);
});

test('#drawPicker opens a long prefilled text with its end in view', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: name',
      items: [],
      selected: -1,
      input: buildTextField(`start ${'x'.repeat(200)} end`),
      hint: '⏎ next · esc back',
    },
    terminal.write,
  );

  expect(terminal.getText()).toMatch(new RegExp(`> …x+ end${KEYS.esc}\\[93m█`, 'u'));
});

test('#drawPicker draws a bold block over the character under the caret of a normal-mode field', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: name',
      items: [],
      selected: -1,
      input: {
        value: 'abc',
        caret: 1,
        scroll: 0,
        vim: { ...buildVimState({ value: 'abc', caret: 1 }), mode: 'normal' },
      },
      hint: '⏎ next · esc back',
    },
    terminal.write,
  );

  expect(terminal.getText()).toInclude(`> a${KEYS.esc}[1;7;93mb${KEYS.esc}[0mc`);
});

test('#drawPicker draws the caret of an insert-mode field as it always did', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: name',
      items: [],
      selected: -1,
      input: { value: 'abc', caret: 1, scroll: 0, vim: buildVimState({ value: 'abc', caret: 1 }) },
      hint: '⏎ next · esc back',
    },
    terminal.write,
  );

  expect(terminal.getText()).toInclude(`> a${KEYS.esc}[7;93mb${KEYS.esc}[0mc`);
});

test('#drawPicker starts the hint of a normal-mode field with the mode', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: name',
      items: [],
      selected: -1,
      input: {
        value: 'abc',
        caret: 1,
        scroll: 0,
        vim: { ...buildVimState({ value: 'abc', caret: 1 }), mode: 'normal' },
      },
      hint: '⏎ next · esc back',
    },
    terminal.write,
  );

  expect(terminal.getText()).toInclude('NORMAL · ⏎ next · esc back');
});

test.each<[string, number, string]>([
  ['dims it after an unselected item', -1, `Grove${KEYS.esc}[90m  rv${KEYS.esc}[0m`],
  ['keeps the selected row inverse throughout', 0, `${KEYS.esc}[7mGrove  rv `],
])('#drawPicker draws the detail of a row and %s', (_case, selected, drawn) => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: agent',
      items: ['Grove'],
      details: new Map([[0, 'rv']]),
      selected,
      input: buildTextField(''),
      hint: '⏎ select',
    },
    terminal.write,
  );

  expect(terminal.getText()).toInclude(drawn);
});

test('#drawPicker cuts a row and its detail to the width of the box', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: agent',
      items: ['g'.repeat(70)],
      details: new Map([[0, 'detail-that-runs-past-the-box']]),
      selected: -1,
      input: buildTextField(''),
      hint: '⏎ select',
    },
    terminal.write,
  );

  // an 80-column terminal leaves a row 72 characters
  expect(terminal.getText()).toInclude(`${'g'.repeat(70)}${KEYS.esc}[90m …${KEYS.esc}[0m`);
});

test('#drawPicker leaves out an emoji that its detail would cut in half', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: agent',
      items: [`${'g'.repeat(70)}🍎`],
      details: new Map([[0, 'pear']]),
      selected: -1,
      input: buildTextField(''),
      hint: '⏎ select',
    },
    terminal.write,
  );

  expect(terminal.getText()).toInclude(`${'g'.repeat(70)}… `);
});

test('#drawPicker shows the whole hint when its decomposed accents fit the box', () => {
  const terminal = buildStubTerminal();
  const hint = `where /${'e\u{301}'.repeat(19)} runs · type to filter · esc back`;

  drawPicker(
    { title: 'spawn: target', items: [], selected: -1, input: buildTextField(''), hint },
    terminal.write,
  );

  expect(terminal.getText()).toInclude(hint);
});

test.each([
  {
    place: 'an unselected row',
    title: 'spawn: agent',
    item: '木'.repeat(10),
    typed: '',
    selected: -1,
  },
  { place: 'a selected row', title: 'spawn: agent', item: '木'.repeat(10), typed: '', selected: 0 },
  { place: 'a cut row', title: 'spawn: agent', item: '木'.repeat(60), typed: '', selected: -1 },
  {
    place: 'typed text',
    title: 'spawn: agent',
    item: 'Grove',
    typed: '木'.repeat(10),
    selected: -1,
  },
  { place: 'a title', title: '木'.repeat(10), item: 'Grove', typed: '', selected: -1 },
  { place: 'a cut title', title: '木'.repeat(60), item: 'Grove', typed: '', selected: -1 },
])('#drawPicker keeps every line as wide as the box with wide characters in $place', (row) => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: row.title,
      items: [row.item],
      selected: row.selected,
      input: buildTextField(row.typed),
      hint: '⏎ select',
    },
    terminal.write,
  );

  const boxRows = terminal
    .getText()
    .replaceAll(KEYS.esc, '')
    .split(/\[[0-9;]+H/u)
    .map((line) => line.replaceAll(/\[[0-9;?]*[A-Za-z]/gu, ''))
    .filter((line) => /^[┌│├└]/u.test(line));

  expect(new Set(boxRows.map((line) => measureWidth(line))).size).toBe(1);
});

test('#drawPicker keeps the right border in line under a hint of wide characters', () => {
  const terminal = buildStubTerminal();

  drawPicker(
    {
      title: 'spawn: target',
      items: [],
      selected: -1,
      input: buildTextField(''),
      hint: `where /${'木'.repeat(10)} runs`,
    },
    terminal.write,
  );

  const boxRows = terminal
    .getText()
    .replaceAll(KEYS.esc, '')
    .split(/\[[0-9;]+H/u)
    .map((row) => row.replaceAll(/\[[0-9;?]*[A-Za-z]/gu, ''))
    .filter((row) => row.startsWith('│'));

  expect(new Set(boxRows.map((row) => measureWidth(row))).size).toBe(1);
});

import { expect, test } from 'bun:test';
import { buildMenuView } from './build-menu-view';

test('it gives a menu whose options changed key letters another token', () => {
  const before = buildMenuView({
    text: 'Trust this folder?',
    options: [
      { label: 'Yes, trust it', checked: null, key: 'y' },
      { label: 'No, leave', checked: null, key: 'n' },
    ],
    highlighted: -1,
  });

  const after = buildMenuView({
    text: 'Trust this folder?',
    options: [
      { label: 'Yes, trust it', checked: null, key: 'a' },
      { label: 'No, leave', checked: null, key: 'b' },
    ],
    highlighted: -1,
  });

  const token = expect.stringMatching(/^[0-9a-f]{16}$/u);

  expect(before).toStrictEqual({
    text: 'Trust this folder?',
    options: [
      { option: 1, label: 'Yes, trust it', checked: null, highlighted: false },
      { option: 2, label: 'No, leave', checked: null, highlighted: false },
    ],
    menuToken: token,
  });

  expect(after).toStrictEqual({
    text: 'Trust this folder?',
    options: [
      { option: 1, label: 'Yes, trust it', checked: null, highlighted: false },
      { option: 2, label: 'No, leave', checked: null, highlighted: false },
    ],
    menuToken: token,
  });

  expect(after.menuToken).not.toBe(before.menuToken);
});

test('it gives a menu the same token wherever its cursor sits', () => {
  const first = buildMenuView({
    text: 'Pick one',
    options: [
      { label: 'alder', checked: null },
      { label: 'birch', checked: null },
    ],
    highlighted: 0,
  });

  const second = buildMenuView({
    text: 'Pick one',
    options: [
      { label: 'alder', checked: null },
      { label: 'birch', checked: null },
    ],
    highlighted: 1,
  });

  expect(second.menuToken).toBe(first.menuToken);
});

test('it numbers options by their place in the list and keeps the numbers the agent printed', () => {
  const view = buildMenuView({
    text: 'Allow the edit?',
    options: [
      { label: 'Yes, for this session', printed: 2, checked: null },
      { label: 'Yes', printed: 3, checked: null },
      { label: 'No', printed: 4, checked: null },
      { label: 'Yes, and stop asking', checked: null },
    ],
    highlighted: 1,
  });

  expect(view.options).toStrictEqual([
    { option: 1, printed: 2, label: 'Yes, for this session', checked: null, highlighted: false },
    { option: 2, printed: 3, label: 'Yes', checked: null, highlighted: true },
    { option: 3, printed: 4, label: 'No', checked: null, highlighted: false },
    { option: 4, label: 'Yes, and stop asking', checked: null, highlighted: false },
  ]);
});

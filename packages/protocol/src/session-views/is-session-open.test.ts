import { expect, test } from 'bun:test';
import { isSessionOpen } from './is-session-open';

test.each([
  { label: 'a headless session between turns', mode: 'headless', state: 'done', alive: false },
  { label: 'a headless session whose turn runs', mode: 'headless', state: 'working', alive: true },
  { label: 'a terminal session whose agent runs', mode: 'pty', state: 'done', alive: true },
])('it reads $label as open', (session) => {
  expect(isSessionOpen(session)).toStrictEqual(true);
});

test.each([
  {
    label: 'a killed headless session whose turn still exits',
    mode: 'headless',
    state: 'exited',
    alive: true,
  },
  { label: 'a terminal session whose agent ended', mode: 'pty', state: 'done', alive: false },
])('it reads $label as not open', (session) => {
  expect(isSessionOpen(session)).toStrictEqual(false);
});

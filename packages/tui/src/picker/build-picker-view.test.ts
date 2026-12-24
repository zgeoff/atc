import { expect, onTestFinished, test } from 'bun:test';
import { parseConfig } from '@atc/config';
import { buildStubHarnessPlugins } from '@atc/config/test-utils/build-stub-harness-plugins';
import { buildStubClock } from '@atc/core/test-utils/build-stub-clock';
import { resolveHomeDir } from '@atcx/contract/light';
import { buildPickerContext } from './build-picker-context';
import { buildPickerView } from './build-picker-view';

function setupTest() {
  const deps = {
    primaryDaemon: null,
    upDaemons: () => [null],
    sendRequest: () => Promise.resolve({}),
    ptyRows: () => 24,
    isLeaderKey: () => false,
    getLastUsedAgent: () => 'claude' as const,
    scheduleStatus: () => {},
    showBase: () => {},
    attach: () => Promise.resolve(),
    write: () => {},
    cwd: resolveHomeDir(),
    home: resolveHomeDir(),
    readConfig: () => parseConfig(buildStubHarnessPlugins(), {}),
    keymap: 'standard' as const,
    onDropAnswer: () => {},
    clock: buildStubClock(1_000_000_000),
  };

  return { deps };
}

test('#buildPickerView highlights the last workspace row for a selection past the end', () => {
  const ctx = setupTest();

  const view = buildPickerView(
    {
      ...buildPickerContext(false, 'claude', null),
      step: 'list',
      alternateURL: 'git@example.com:orchard.git',
      selected: 4,
    },
    ctx.deps,
  );

  expect(view.selected).toBe(0);
});

test('#buildPickerView says that typing filters the refs', () => {
  const ctx = setupTest();
  const columns = process.stdout.columns;

  onTestFinished(() => {
    process.stdout.columns = columns;
  });

  process.stdout.columns = 80;

  const view = buildPickerView(
    { ...buildPickerContext(false, 'claude', null), step: 'ref' },
    ctx.deps,
  );

  expect(view.hint).toBe('type to filter, or a full commit id · ↑↓ move · ⏎ select · esc back');
});

test('#buildPickerView keeps esc back in the ref hint in vim normal mode on 80 columns', () => {
  const ctx = setupTest();
  const columns = process.stdout.columns;

  onTestFinished(() => {
    process.stdout.columns = columns;
  });

  process.stdout.columns = 80;

  const view = buildPickerView(
    {
      ...buildPickerContext(false, 'claude', null),
      step: 'ref',
      input: {
        value: '',
        caret: 0,
        scroll: 0,
        vim: {
          mode: 'normal',
          pending: [],
          register: '',
          undo: [],
          redo: [],
          visit: null,
          lastFind: null,
          lastChange: null,
        },
      },
    },
    ctx.deps,
  );

  expect(view.hint).toBe('type to filter, or a full commit id · ⏎ select · esc back');
});

test('#buildPickerView keeps the move keys in the ref hint in vim normal mode on 100 columns', () => {
  const ctx = setupTest();
  const columns = process.stdout.columns;

  onTestFinished(() => {
    process.stdout.columns = columns;
  });

  process.stdout.columns = 100;

  const view = buildPickerView(
    {
      ...buildPickerContext(false, 'claude', null),
      step: 'ref',
      input: {
        value: '',
        caret: 0,
        scroll: 0,
        vim: {
          mode: 'normal',
          pending: [],
          register: '',
          undo: [],
          redo: [],
          visit: null,
          lastFind: null,
          lastChange: null,
        },
      },
    },
    ctx.deps,
  );

  expect(view.hint).toBe('type to filter, or a full commit id · ↑↓ move · ⏎ select · esc back');
});

test('#buildPickerView shows an agent id only when it differs from the label in more than case', () => {
  const ctx = setupTest();

  const view = buildPickerView(
    {
      ...buildPickerContext(false, 'claude', null),
      step: 'agent',
      agentStepWait: null,
      picks: [
        { agent: 'claude', label: 'Claude' },
        { agent: 'orchard', label: 'Fruit Gateway' },
      ],
    },
    ctx.deps,
  );

  expect(view.details).toStrictEqual(new Map([[1, 'orchard']]));
});

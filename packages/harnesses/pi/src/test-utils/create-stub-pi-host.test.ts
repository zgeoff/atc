import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import { createStubPiHost } from './create-stub-pi-host';

test('it hands the stand-in host the answers of each turn in its last argument', () => {
  const directory = createTempDir('atc-stub-pi-host-').path;
  const host = createStubPiHost(directory, { 1: [{ text: 'Done.' }], 2: [{ exit: 1 }] });
  const answers: unknown = JSON.parse(readFileSync(host.args.at(-1) ?? '', 'utf8'));

  expect({ argv: host.atcArgv, answers }).toStrictEqual({
    argv: [process.execPath, expect.stringMatching(/run-stub-pi-host\.ts$/u)],
    answers: { 1: [{ text: 'Done.' }], 2: [{ exit: 1 }] },
  });
});

test('it reports a turn as hung once its host marks the hang beside the script', () => {
  const directory = createTempDir('atc-stub-pi-host-').path;
  const host = createStubPiHost(directory, { 1: [{ hang: true }] });

  writeFileSync(join(directory, 'turn-1-hung'), '');

  expect({ first: host.probeHang(1), second: host.probeHang(2) }).toStrictEqual({
    first: true,
    second: false,
  });
});

import { expect, test } from 'bun:test';
import { findOtherPlatform, pickPlatformSuites } from './pick-platform-suites.ts';

test.each([
  [
    'linux',
    [
      'packages/app/e2e/start-daemon-boot.test.ts',
      'packages/app/e2e/peer-linux.test.ts',
      'packages/app/e2e/peer-macos.test.ts',
    ],
    ['packages/app/e2e/start-daemon-boot.test.ts', 'packages/app/e2e/peer-linux.test.ts'],
  ],
  [
    'darwin',
    [
      'packages/app/e2e/start-daemon-boot.test.ts',
      'packages/app/e2e/peer-linux.test.ts',
      'packages/app/e2e/peer-macos.test.ts',
    ],
    ['packages/app/e2e/start-daemon-boot.test.ts', 'packages/app/e2e/peer-macos.test.ts'],
  ],
  [
    'win32',
    [
      'packages/app/e2e/start-daemon-boot.test.ts',
      'packages/app/e2e/peer-linux.test.ts',
      'packages/app/e2e/peer-macos.test.ts',
    ],
    ['packages/app/e2e/start-daemon-boot.test.ts'],
  ],
])('#pickPlatformSuites picks the suites to run on %s', (platform, suites, expected) => {
  expect(pickPlatformSuites(suites, platform)).toStrictEqual(expected);
});

test.each([
  ['packages/app/e2e/start-daemon-boot.test.ts', 'linux', null],
  ['packages/app/e2e/start-daemon-boot.test.ts', 'darwin', null],
  ['packages/app/e2e/start-daemon-boot.test.ts', 'win32', null],
  ['packages/app/e2e/peer-linux.test.ts', 'linux', null],
  ['packages/app/e2e/peer-linux.test.ts', 'darwin', 'Linux'],
  ['packages/app/e2e/peer-macos.test.ts', 'darwin', null],
  ['packages/app/e2e/peer-macos.test.ts', 'linux', 'macOS'],
  ['packages/app/e2e/peer-linux.test.ts', 'win32', 'Linux'],
  ['packages/app/e2e/peer-macos.test.ts', 'win32', 'macOS'],
])('#findOtherPlatform for %s on %s finds %s', (suite, platform, expected) => {
  expect(findOtherPlatform(suite, platform)).toStrictEqual(expected);
});

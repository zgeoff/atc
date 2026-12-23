import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { startTestImpd } from '@impz/testing';
import type { TestImpd } from '@impz/testing';
import { registerTestCleanup } from '@zgeoff/testing';
import { startStubImpdGuest } from './start-stub-impd-guest';
import type { StubImpdGuest } from './start-stub-impd-guest';

interface GuestBackedImpdOptions {
  // Each imp's HOME is <guestRoot>/<imp name>/home. The test impd's temp folders go beside it.
  readonly guestRoot: string;

  // The test image to seed, so an imp can be made from it.
  readonly image?: string;

  // True under bun test. A plain process, such as a verify launcher, passes false and calls stop.
  readonly registerCleanup?: boolean;
}

export interface GuestBackedImpd {
  // The guest's front. An ImpPort, an imp target's config and every caller dial it, never
  // impd.url.
  readonly url: string;

  // A manage token for every imp, made for this run. The guest refuses the public test token.
  readonly adminToken: string;

  // The test impd behind the guest. Its client holds the public test token, and dials it directly.
  readonly impd: TestImpd;
  readonly stop: () => Promise<void>;
}

// Starts a test impd with the stand-in guest in front of it. On a failure partway through, it
// stops whatever it started before it throws.
export async function startGuestBackedImpd(
  options: GuestBackedImpdOptions,
): Promise<GuestBackedImpd> {
  const guestRoot = resolve(options.guestRoot);

  mkdirSync(guestRoot, { recursive: true, mode: 0o700 });

  // The test impd makes its folders under the OS temp folder, so they go into the run's folder,
  // and the run's sweep removes what a killed run leaves.
  const tempDir = mkdtempSync(join(dirname(guestRoot), 'impd-tmp-'));

  const stops: (() => Promise<void> | void)[] = [
    () => {
      rmSync(tempDir, { recursive: true, force: true });
    },
  ];

  const stopStarted = async (): Promise<void> => {
    const failures: unknown[] = [];

    for (const stop of stops.splice(0).toReversed()) {
      try {
        await stop();
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length > 0) {
      throw new AggregateError(failures, 'the guest-backed impd did not stop cleanly');
    }
  };

  try {
    const impd = await startImpdIn(tempDir);

    stops.push(impd.stop);

    if (options.image !== undefined) {
      await impd.seedImage(options.image);
    }

    const admin = await impd.client.tokens.create({
      name: `admin-${randomBytes(6).toString('hex')}`,
      scope: 'manage',
    });

    const guest: StubImpdGuest = startStubImpdGuest({
      upstreamUrl: impd.url,
      guestRoot,
      registerCleanup: false,
    });

    stops.push(guest.stop);

    const stop = options.registerCleanup === false ? stopStarted : registerTestCleanup(stopStarted);

    return { url: guest.url, adminToken: admin.secret, impd, stop };
  } catch (error) {
    await stopStarted();

    throw error;
  }
}

// The test impd reads the temp folder only as it starts, before its first wait, so the change of
// TMPDIR is undone before any other code runs.
function startImpdIn(tempDir: string): Promise<TestImpd> {
  const previous = process.env['TMPDIR'];

  process.env['TMPDIR'] = tempDir;

  try {
    return startTestImpd();
  } finally {
    if (previous === undefined) {
      delete process.env['TMPDIR'];
    } else {
      process.env['TMPDIR'] = previous;
    }
  }
}

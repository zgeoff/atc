import { findOtherPlatform, pickPlatformSuites } from './pick-platform-suites.ts';

// `needs <suite>` prints the OS a suite for another platform needs, and nothing for a suite that runs here.
// `pick <suite>...` prints one line per suite that runs here, and a note on stderr for each that does not.
export function printSuiteRule(args: readonly string[], platform: string): number {
  const [mode, ...suites] = args;

  if (mode === 'needs') {
    for (const suite of suites) {
      const osName = findOtherPlatform(suite, platform);

      if (osName !== null) {
        process.stdout.write(`${osName}\n`);
      }
    }

    return 0;
  }

  if (mode === 'pick') {
    const picked = new Set(pickPlatformSuites(suites, platform));

    for (const suite of suites) {
      const osName = findOtherPlatform(suite, platform);

      if (picked.has(suite)) {
        process.stdout.write(`${suite}\n`);
      } else if (osName !== null) {
        process.stderr.write(`with-e2e-paths: skipping ${suite}, which runs only on ${osName}\n`);
      }
    }

    return 0;
  }

  process.stderr.write('print-suite-rule: pass needs or pick, then the suites\n');

  return 2;
}

if (import.meta.main) {
  // A test of the shell script names the platform, so its cases hold on a macOS host too.
  process.exitCode = printSuiteRule(
    process.argv.slice(2),
    process.env['ATC_E2E_PLATFORM'] ?? process.platform,
  );
}

const suffixOwners = [
  { suffix: '-linux.test.ts', platform: 'linux', osName: 'Linux' },
  { suffix: '-macos.test.ts', platform: 'darwin', osName: 'macOS' },
] as const;

export function pickPlatformSuites(suites: readonly string[], platform: string): readonly string[] {
  return suites.filter((suite) => findOtherPlatform(suite, platform) === null);
}

export function findOtherPlatform(suite: string, platform: string): string | null {
  const owner = suffixOwners.find((entry) => suite.endsWith(entry.suffix));

  return owner === undefined || owner.platform === platform ? null : owner.osName;
}

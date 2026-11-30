import { expect, test } from 'bun:test';
import { readCloneSource } from './read-clone-source';

interface MirrorHolder {
  readonly mirror: string;
}

test('it calls cloneSource as a method of the provider, so a method that reads this works', async () => {
  const logs: string[] = [];

  const provider = {
    mirror: 'https://mirror.test/x.git',
    cloneSource(this: MirrorHolder) {
      return Promise.resolve({
        ok: true as const,
        url: this.mirror,
        sha: 'a'.repeat(40),
        branch: 'main',
      });
    },
  };

  const accepted = await readCloneSource(
    provider,
    { url: 'https://example.test/x.git', ref: 'main' },
    {
      sessionID: 's-1',
      log: (line) => {
        logs.push(line);
      },
    },
  );

  expect(accepted?.source.url).toBe('https://mirror.test/x.git');
  expect(logs).toStrictEqual([]);
});

import { expect, test } from 'bun:test';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { runLocalCommand } from '@atc/plugin-api/test-utils/run-local-command';
import { registerTestCleanup } from '@zgeoff/testing';
import { createTempDir } from '@zgeoff/testing/fs';
import { spawnSync } from 'bun';
import { OPEN_LOG_FILE_SCRIPT, createLogHost } from './create-log-host';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-log-host-');
  const home = join(temporaryDirectory.path, 'home');

  mkdirSync(join(home, 'projects', 'p1', 'notes'), { recursive: true });

  return {
    home,
    outside: temporaryDirectory.path,
    host: createLogHost({ runCommand: runLocalCommand }, 'local'),
  };
}

test('it lists the regular files below a folder with their sizes', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.home, 'projects', 'p1', 's1.jsonl'), 'abc\n');
  writeFileSync(join(ctx.home, 'projects', 'p1', 'notes', 'n1.jsonl'), 'abcdef\n');

  const listed = await ctx.host.listFiles({ home: ctx.home, folder: 'projects' }, 3, '*.jsonl');

  expect(listed?.toSorted((left, right) => left.name.localeCompare(right.name))).toStrictEqual([
    { name: 'p1/notes/n1.jsonl', size: 7 },
    { name: 'p1/s1.jsonl', size: 4 },
  ]);
});

test('it lists no file that is a link', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.outside, 'secret.jsonl'), 'secret\n');
  symlinkSync(join(ctx.outside, 'secret.jsonl'), join(ctx.home, 'projects', 'p1', 's1.jsonl'));

  const listed = await ctx.host.listFiles({ home: ctx.home, folder: 'projects' }, 3, '*.jsonl');

  expect(listed).toStrictEqual([]);
});

test('it lists nothing below a folder that is a link', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.outside, 'elsewhere'));
  writeFileSync(join(ctx.outside, 'elsewhere', 's1.jsonl'), 'secret\n');
  symlinkSync(join(ctx.outside, 'elsewhere'), join(ctx.home, 'linked'));

  const listed = await ctx.host.listFiles({ home: ctx.home, folder: 'linked' }, 3, '*.jsonl');

  expect(listed).toBeNull();
});

test('it lists nothing for a home that does not exist', async () => {
  const ctx = setupTest();

  const listed = await ctx.host.listFiles(
    { home: join(ctx.outside, 'no-home'), folder: 'projects' },
    3,
    '*.jsonl',
  );

  expect(listed).toBeNull();
});

test('it lists a home that is itself a link', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.home, 'projects', 'p1', 's1.jsonl'), 'abc\n');
  symlinkSync(ctx.home, join(ctx.outside, 'home-link'));

  const listed = await ctx.host.listFiles(
    { home: join(ctx.outside, 'home-link'), folder: 'projects' },
    3,
    '*.jsonl',
  );

  expect(listed).toStrictEqual([{ name: 'p1/s1.jsonl', size: 4 }]);
});

test('it reads a window of a file below a folder', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.home, 'projects', 'p1', 'notes', 'n1.jsonl'), 'first turn\nsecond turn\n');

  const window = await ctx.host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    'notes/n1.jsonl',
    11,
    6,
  );

  expect(window).toStrictEqual({ size: 23, bytes: Buffer.from('second'), readBytes: 23 });
});

test('it reads nothing of a file that is a link', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.outside, 'secret.jsonl'), 'secret\n');
  symlinkSync(join(ctx.outside, 'secret.jsonl'), join(ctx.home, 'projects', 'p1', 's1.jsonl'));

  const window = await ctx.host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    's1.jsonl',
    0,
    100,
  );

  expect(window).toBeNull();
});

test('it reads nothing through a folder that is a link', async () => {
  const ctx = setupTest();

  mkdirSync(join(ctx.outside, 'elsewhere'));
  writeFileSync(join(ctx.outside, 'elsewhere', 'n1.jsonl'), 'secret\n');
  symlinkSync(join(ctx.outside, 'elsewhere'), join(ctx.home, 'projects', 'p1', 'linked'));

  const window = await ctx.host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    'linked/n1.jsonl',
    0,
    100,
  );

  expect(window).toBeNull();
});

test('it reads nothing of a file that is gone', async () => {
  const ctx = setupTest();

  const window = await ctx.host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    'gone.jsonl',
    0,
    100,
  );

  expect(window).toBeNull();
});

test('it never reads the file of another folder while a folder is swapped for a link', async () => {
  const ctx = setupTest();
  const folder = join(ctx.home, 'projects', 'p1');
  const kept = join(ctx.home, 'projects', 'p1-kept');
  const decoy = join(ctx.outside, 'decoy');

  mkdirSync(decoy);
  writeFileSync(join(decoy, 'n1.jsonl'), 'secret\n');
  writeFileSync(join(folder, 'n1.jsonl'), 'inside\n');

  let isSwapping = true;
  let isLinked = false;

  const swap = () => {
    if (!isSwapping) {
      return;
    }

    if (isLinked) {
      rmSync(folder);
      renameSync(kept, folder);
    } else {
      renameSync(folder, kept);
      symlinkSync(decoy, folder);
    }

    isLinked = !isLinked;

    setImmediate(swap);
  };

  setImmediate(swap);

  const texts: string[] = [];

  for (let attempt = 0; attempt < 40; attempt += 1) {
    const window = await ctx.host
      .readWindow({ home: ctx.home, folder: 'projects/p1' }, 'n1.jsonl', 0, 100)
      .catch(() => null);

    const text = window === null ? '' : Buffer.from(window.bytes).toString();

    texts.push(text);
  }

  isSwapping = false;

  expect(texts.filter((text) => text.includes('secret'))).toStrictEqual([]);
});

test('it reads the file it opened, never a pipe swapped in at its name', async () => {
  const ctx = setupTest();
  const folder = join(ctx.home, 'projects', 'p1');
  const stage = join(ctx.outside, 'stage');
  const shims = join(ctx.outside, 'shims');
  const name = join(folder, 'n1.jsonl');
  const kept = join(ctx.outside, 'kept.jsonl');

  writeFileSync(name, 'inside\n');
  mkdirSync(shims);
  spawnSync(['mkfifo', stage]);

  for (const tool of ['wc', 'ls']) {
    writeFileSync(
      join(shims, tool),
      `#!/bin/sh\n[ -p '${stage}' ] && mv '${name}' '${kept}' && mv '${stage}' '${name}'\nexec '${Bun.which(tool)}' "$@"\n`,
      { mode: 0o755 },
    );
  }

  const host = createLogHost(
    {
      runCommand: (spec) =>
        runLocalCommand({
          ...spec,
          argv: ['env', `PATH=${shims}:${process.env['PATH']}`, ...spec.argv],
        }),
    },
    'local',
  );

  const window = await host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    'n1.jsonl',
    0,
    100,
  );

  expect(window).toStrictEqual({ size: 7, bytes: Buffer.from('inside\n'), readBytes: 7 });
});

test('it lists no file that has another hard link', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.outside, 'secret.jsonl'), 'secret\n');
  linkSync(join(ctx.outside, 'secret.jsonl'), join(ctx.home, 'projects', 'p1', 's1.jsonl'));

  const listed = await ctx.host.listFiles({ home: ctx.home, folder: 'projects' }, 3, '*.jsonl');

  expect(listed).toStrictEqual([]);
});

test('it reads nothing of a file that has another hard link', async () => {
  const ctx = setupTest();

  writeFileSync(join(ctx.outside, 'secret.jsonl'), 'secret\n');
  linkSync(join(ctx.outside, 'secret.jsonl'), join(ctx.home, 'projects', 'p1', 's1.jsonl'));

  const window = await ctx.host.readWindow(
    { home: ctx.home, folder: 'projects/p1' },
    's1.jsonl',
    0,
    100,
  );

  expect(window).toBeNull();
});

test('it fails a listing that cannot read a folder below it', async () => {
  const ctx = setupTest();
  const closed = join(ctx.home, 'projects', 'p1', 'notes');

  writeFileSync(join(ctx.home, 'projects', 'p1', 's1.jsonl'), 'abc\n');
  chmodSync(closed, 0o000);

  registerTestCleanup(() => {
    chmodSync(closed, 0o755);
  });

  const listed = ctx.host.listFiles({ home: ctx.home, folder: 'projects' }, 3, '*.jsonl');

  await expect(listed).rejects.toThrow('the session log could not be read');
});

test('it fails a listing whose folder exists but cannot be entered', async () => {
  const ctx = setupTest();
  const closed = join(ctx.home, 'projects');

  chmodSync(closed, 0o000);

  registerTestCleanup(() => {
    chmodSync(closed, 0o755);
  });

  const listed = ctx.host.listFiles({ home: ctx.home, folder: 'projects/p1' }, 3, '*.jsonl');

  await expect(listed).rejects.toThrow('the session log could not be read');
});

test('it refuses a pipe at the name it opens, without waiting for a writer', async () => {
  const ctx = setupTest();
  const pipe = join(ctx.outside, 'n1.jsonl');

  spawnSync(['mkfifo', pipe]);

  const opened = Bun.spawn(['sh', '-c', OPEN_LOG_FILE_SCRIPT, 'sh', pipe, 'cat'], {
    stdout: 'pipe',
    timeout: 2000,
  });

  const exitCode = await opened.exited;

  expect(exitCode).toBe(3);
});

test('it runs the command with the regular file it opened as its input', async () => {
  const ctx = setupTest();
  const name = join(ctx.outside, 'n1.jsonl');

  writeFileSync(name, 'inside\n');

  const opened = Bun.spawn(['sh', '-c', OPEN_LOG_FILE_SCRIPT, 'sh', name, 'cat'], {
    stdout: 'pipe',
  });

  const output = await new Response(opened.stdout).text();

  const exitCode = await opened.exited;

  expect([exitCode, output]).toStrictEqual([0, 'inside\n']);
});

test('it runs the command with the file it opened on a host with no perl', async () => {
  const ctx = setupTest();
  const name = join(ctx.outside, 'n1.jsonl');
  const tools = join(ctx.outside, 'tools');

  writeFileSync(name, 'inside\n');
  mkdirSync(tools);

  for (const tool of ['cat', 'sleep']) {
    symlinkSync(Bun.which(tool) ?? tool, join(tools, tool));
  }

  const opened = Bun.spawn(['/bin/sh', '-c', OPEN_LOG_FILE_SCRIPT, 'sh', name, 'cat'], {
    stdout: 'pipe',
    env: { PATH: tools },
  });

  const output = await new Response(opened.stdout).text();

  const exitCode = await opened.exited;

  expect([exitCode, output]).toStrictEqual([0, 'inside\n']);
});

test('it lists and reads the size in bytes whatever block size the host environment sets', async () => {
  const ctx = setupTest();

  const host = createLogHost(
    {
      runCommand: (spec) =>
        runLocalCommand({
          ...spec,
          argv: ['env', 'LS_BLOCK_SIZE=1K', 'BLOCK_SIZE=1K', ...spec.argv],
        }),
    },
    'local',
  );

  writeFileSync(join(ctx.home, 'projects', 'p1', 's1.jsonl'), 'x'.repeat(6697));

  const listed = await host.listFiles({ home: ctx.home, folder: 'projects' }, 3, '*.jsonl');
  const window = await host.readWindow({ home: ctx.home, folder: 'projects' }, 'p1/s1.jsonl', 0, 4);

  expect([listed, window?.size]).toStrictEqual([[{ name: 'p1/s1.jsonl', size: 6697 }], 6697]);
});

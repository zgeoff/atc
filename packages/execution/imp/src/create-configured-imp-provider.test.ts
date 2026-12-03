import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir } from '@zgeoff/testing/fs';
import invariant from 'tiny-invariant';
import { createConfiguredImpProvider } from './create-configured-imp-provider';
import { startStubCloneMirror } from './test-utils/start-stub-clone-mirror';

function setupTest() {
  const temporaryDirectory = createTempDir('atc-build-imp-provider-');

  return { directory: temporaryDirectory.path };
}

test('it builds no provider for an imp target without a url', () => {
  expect(
    createConfiguredImpProvider('box', { tokenEnv: 'ATC_TEST_IMP_TOKEN' }, '1.0.0', {}),
  ).toStrictEqual({
    provider: null,
    problem: null,
  });
});

test("it builds an imp provider that takes the target's guest options", async () => {
  const built = createConfiguredImpProvider(
    'box',
    {
      url: 'http://127.0.0.1:9',
      tokenEnv: 'ATC_TEST_IMP_TOKEN',
      guestDir: '/srv/atc',
      guestATC: '/usr/local/bin/atc',
    },
    '1.0.0',
    { ATC_TEST_IMP_TOKEN: 'token-value' },
  );

  invariant(built.provider !== null, 'expected an imp provider');

  const guest = await built.provider.readGuest('s1');

  expect(built.problem).toBeNull();
  expect(built.provider?.kind).toBe('imp');

  expect(guest).toStrictEqual({
    directory: '/srv/atc',
    atc: '/srv/atc/bin/atc',
    signIn: null,
  });
});

test('it builds an imp provider with no token for a target that sets no tokenEnv', () => {
  const built = createConfiguredImpProvider('box', { url: 'http://127.0.0.1:9' }, '1.0.0', {});

  expect(built.problem).toBeNull();
  expect(built.provider?.kind).toBe('imp');
});

test('it reports a target whose tokenEnv variable is unset, without a provider', () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', tokenEnv: 'ATC_TEST_IMP_TOKEN' },
    '1.0.0',
    { OTHER: 'other-value' },
  );

  expect(built).toStrictEqual({
    provider: null,
    problem:
      'target "box" reads its impd token from ATC_TEST_IMP_TOKEN, which is unset or empty in the daemon\'s environment',
  });
});

test('it reports a target whose tokenEnv variable is empty, without a provider', () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', tokenEnv: 'ATC_TEST_IMP_TOKEN' },
    '1.0.0',
    { ATC_TEST_IMP_TOKEN: '' },
  );

  expect(built).toStrictEqual({
    provider: null,
    problem:
      'target "box" reads its impd token from ATC_TEST_IMP_TOKEN, which is unset or empty in the daemon\'s environment',
  });
});

test('it reports a target whose tokenEnv is not a non-empty string, without a provider', () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', tokenEnv: 7 },
    '1.0.0',
    {},
  );

  expect(built).toStrictEqual({
    provider: null,
    problem: 'target "box" must give tokenEnv as a non-empty string',
  });
});

test('it builds an imp provider for a target whose token file holds a token', () => {
  const ctx = setupTest();
  const tokenPath = join(ctx.directory, 'imp-token');

  writeFileSync(tokenPath, 'file-token\n');

  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', tokenFile: tokenPath },
    '1.0.0',
    {},
  );

  expect(built.problem).toBeNull();
  expect(built.provider?.kind).toBe('imp');
});

test('it reports a target that gives both tokenEnv and tokenFile, without a provider', () => {
  const ctx = setupTest();
  const tokenPath = join(ctx.directory, 'imp-token');

  writeFileSync(tokenPath, 'file-token\n');

  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', tokenEnv: 'ATC_TEST_IMP_TOKEN', tokenFile: tokenPath },
    '1.0.0',
    { ATC_TEST_IMP_TOKEN: 'token-value' },
  );

  expect(built).toStrictEqual({
    provider: null,
    problem: 'target "box" must give its impd token through tokenEnv or tokenFile, not both',
  });
});

test('it reports a target whose token file is empty, without a provider', () => {
  const ctx = setupTest();
  const tokenPath = join(ctx.directory, 'imp-token');

  writeFileSync(tokenPath, '\n');

  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', tokenFile: tokenPath },
    '1.0.0',
    {},
  );

  expect(built).toStrictEqual({
    provider: null,
    problem: `target "box" reads its impd token from a file it cannot use: the impd token file ${tokenPath} is empty`,
  });
});

test('it reports a target whose token file is missing, without a provider', () => {
  const ctx = setupTest();

  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', tokenFile: join(ctx.directory, 'imp-token') },
    '1.0.0',
    {},
  );

  expect(built).toStrictEqual({
    provider: null,
    problem: `target "box" reads its impd token from a file it cannot use: cannot read the impd token file ${join(ctx.directory, 'imp-token')}: ENOENT`,
  });
});

test('it reports a target whose tokenFile is not a non-empty string, without a provider', () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', tokenFile: '' },
    '1.0.0',
    {},
  );

  expect(built).toStrictEqual({
    provider: null,
    problem: 'target "box" must give tokenFile as a non-empty string',
  });
});

test('it builds an imp provider that names imps under atc- when the target sets no impPrefix', () => {
  const built = createConfiguredImpProvider('box', { url: 'http://127.0.0.1:9' }, '1.0.0', {});

  invariant(built.provider !== null, 'expected an imp provider');

  expect(built.provider.impPrefix).toBe('atc-');
});

test("it builds an imp provider that names imps under the target's impPrefix", () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', impPrefix: 'harness-' },
    '1.0.0',
    {},
  );

  invariant(built.provider !== null, 'expected an imp provider');

  expect(built.provider.impPrefix).toBe('harness-');
  expect(built.provider.getImpName('s1')).toBe('harness-s1');
});

test('it builds an imp provider that refuses a changed auth selection when the target leaves rebindChangedAuth unset', () => {
  const built = createConfiguredImpProvider('box', { url: 'http://127.0.0.1:9' }, '1.0.0', {});

  invariant(built.provider !== null, 'expected an imp provider');

  expect(built.provider.credentials.rebindChangedAuth).toBe(false);
});

test('it builds an imp provider that rebinds a changed auth selection when the target sets rebindChangedAuth', () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', rebindChangedAuth: true },
    '1.0.0',
    {},
  );

  invariant(built.provider !== null, 'expected an imp provider');

  expect(built.provider.credentials.rebindChangedAuth).toBe(true);
});

test('it reports a target whose rebindChangedAuth is not a boolean, without a provider', () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', rebindChangedAuth: 'yes' },
    '1.0.0',
    {},
  );

  expect(built).toStrictEqual({
    provider: null,
    problem: 'target "box" must give rebindChangedAuth as true or false',
  });
});

test('it reports a target whose dropSysAdmin is not a boolean, without a provider', () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', dropSysAdmin: 'yes' },
    '1.0.0',
    {},
  );

  expect(built).toStrictEqual({
    provider: null,
    problem: 'target "box" must give dropSysAdmin as true or false',
  });
});

test('it builds an imp provider for a target whose maxMemoryMib is at least its memoryMib', () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', memoryMib: 1024, maxMemoryMib: 2048 },
    '1.0.0',
    {},
  );

  expect(built.problem).toBeNull();
  expect(built.provider).not.toBeNull();
});

test.each([['2048'], [1536.5], [64], [null]])(
  'it reports a target whose maxMemoryMib is %p, without a provider',
  (maxMemoryMib) => {
    const built = createConfiguredImpProvider(
      'box',
      { url: 'http://127.0.0.1:9', maxMemoryMib },
      '1.0.0',
      {},
    );

    expect(built).toStrictEqual({
      provider: null,
      problem: 'target "box" must give maxMemoryMib as a whole number of MiB, at least 128',
    });
  },
);

test('it reports a target whose maxMemoryMib is below its memoryMib, without a provider', () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', memoryMib: 2048, maxMemoryMib: 1024 },
    '1.0.0',
    {},
  );

  expect(built).toStrictEqual({
    provider: null,
    problem: 'target "box" must give maxMemoryMib at least as large as its memoryMib',
  });
});

test.each([
  [''],
  ['*'],
  ['atc-*'],
  ['Atc-'],
  ['1atc-'],
  ['atc_'],
  ['atc.'],
  ['harnessatc-x'],
  [42],
])('it reports a target whose impPrefix is %p, without a provider', (impPrefix) => {
  expect(
    createConfiguredImpProvider('box', { url: 'http://127.0.0.1:9', impPrefix }, '1.0.0', {}),
  ).toStrictEqual({
    provider: null,
    problem:
      'target "box" must give impPrefix as a lowercase letter followed by up to 10 lowercase letters, digits or hyphens, so every imp name it builds is one impd accepts',
  });
});

test("it builds an imp provider that gives sessions the target's sessionEnv", () => {
  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', sessionEnv: { NOTES_VAULT: 'box/notes-key' } },
    '1.0.0',
    {},
  );

  invariant(built.provider !== null, 'expected an imp provider');

  expect(built.provider.sessionEnv).toStrictEqual({ NOTES_VAULT: 'box/notes-key' });
});

test('it builds an imp provider that sets no session variables when the target leaves sessionEnv unset', () => {
  const built = createConfiguredImpProvider('box', { url: 'http://127.0.0.1:9' }, '1.0.0', {});

  invariant(built.provider !== null, 'expected an imp provider');

  expect(built.provider.sessionEnv).toBeUndefined();
});

test.each([
  ['a list', ['NOTES_VAULT'], 'target "box" must give sessionEnv as an object of variable names'],
  [
    'a lowercase key',
    { notes_vault: 'box/notes-key' },
    'target "box" sessionEnv.notes_vault is not a variable name: use capital letters, digits and underscores',
  ],
  [
    'a key atc sets',
    { ATC_SOCKET: '/run/box.sock' },
    'target "box" sessionEnv.ATC_SOCKET cannot be set: atc or the broker sets or reserves it',
  ],
  [
    'a key that routes around the broker',
    { HTTPS_PROXY: 'http://proxy.box:3128' },
    'target "box" sessionEnv.HTTPS_PROXY cannot be set: atc or the broker sets or reserves it',
  ],
  [
    'a credential key',
    { ANTHROPIC_API_KEY: 'placeholder' },
    'target "box" sessionEnv.ANTHROPIC_API_KEY cannot be set: atc or the broker sets or reserves it',
  ],
  [
    "the session's temporary folder",
    { TMPDIR: '/var/tmp' },
    'target "box" sessionEnv.TMPDIR cannot be set: atc or the broker sets or reserves it',
  ],
  [
    'a value that is not a string',
    { NOTES_VAULT: 7 },
    'target "box" must give sessionEnv.NOTES_VAULT as a string',
  ],
])(
  'it reports a target whose sessionEnv holds %s, without a provider',
  (_case, sessionEnv, problem) => {
    expect(
      createConfiguredImpProvider('box', { url: 'http://127.0.0.1:9', sessionEnv }, '1.0.0', {}),
    ).toStrictEqual({ provider: null, problem });
  },
);

test('it defines no cloneSource for a target that sets no cloneMirror', () => {
  const built = createConfiguredImpProvider('box', { url: 'http://127.0.0.1:9' }, '1.0.0', {});

  invariant(built.provider !== null, 'expected a provider');

  expect(built.provider.cloneSource).toBeUndefined();
});

test('it gives a target with cloneMirror a cloneSource that asks the mirror service', async () => {
  const source = {
    ok: true,
    url: 'git://169.254.77.1:9418/example-org/widgets.git',
    sha: '68f947421a1b2c3d4e5f60718293a4b5c6d7e8f9',
    branch: 'main',
  } as const;

  const stub = startStubCloneMirror(() => Promise.resolve(source));

  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', cloneMirror: { socket: stub.socket } },
    '1.0.0',
    {},
  );

  invariant(built.provider?.cloneSource !== undefined, 'expected a cloneSource');

  const answer = await built.provider.cloneSource({
    url: 'https://github.com/example-org/widgets',
    ref: 'main',
  });

  expect(answer).toStrictEqual(source);
});

test('it gives a target whose mirror socket nobody listens on no source, so the daemon clones from the repository', async () => {
  const ctx = setupTest();

  const built = createConfiguredImpProvider(
    'box',
    { url: 'http://127.0.0.1:9', cloneMirror: { socket: join(ctx.directory, 'none.sock') } },
    '1.0.0',
    {},
  );

  invariant(built.provider?.cloneSource !== undefined, 'expected a cloneSource');

  const answer = await built.provider.cloneSource({
    url: 'https://github.com/example-org/widgets',
    ref: 'main',
  });

  expect(answer.ok).toBe(false);
});

test.each([
  ['a string', 'a.sock', 'must give cloneMirror as an object'],
  ['an array', ['/run/m.sock'], 'must give cloneMirror as an object'],
  ['no socket', {}, 'cloneMirror.socket as a non-empty absolute path'],
  ['an empty socket', { socket: '' }, 'cloneMirror.socket as a non-empty absolute path'],
  [
    'a relative socket',
    { socket: 'run/m.sock' },
    'cloneMirror.socket as a non-empty absolute path',
  ],
  ['a socket that is no string', { socket: 7 }, 'cloneMirror.socket as a non-empty absolute path'],
  ['a socket with a NUL character', { socket: '/run/m\0.sock' }, 'without a NUL character'],
  ['an unknown key', { socket: '/run/m.sock', token: 'x' }, 'cloneMirror.token is not an option'],
])(
  'it reports a target whose cloneMirror is %s, without a provider',
  (_label, cloneMirror, problem) => {
    const built = createConfiguredImpProvider(
      'box',
      { url: 'http://127.0.0.1:9', cloneMirror },
      '1.0.0',
      {},
    );

    expect(built.provider).toBeNull();
    expect(built.problem).toInclude(problem);
  },
);

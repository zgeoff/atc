import { expect, test } from 'bun:test';
import { redactURLCredentials } from './redact-url-credentials';

test.each([
  [
    'a user name and password',
    'https://ada:pw@example.test/repo.git',
    "https://example.test/repo.git':",
  ],
  ['a user name alone', 'git://ada@example.test/repo.git', "git://example.test/repo.git':"],
  [
    'a closing parenthesis in the password',
    'https://ada:pw)tail@example.test/repo.git',
    "https://example.test/repo.git':",
  ],
  [
    'a backslash before the user name',
    String.raw`https://\ada:pw@example.test/repo.git`,
    "https://example.test/repo.git':",
  ],
  [
    'a question mark in the password',
    'https://ada:pw?tail@example.test/repo.git',
    'https://[redacted]',
  ],
  [
    'a slash and a hash in the password',
    'https://ada:pw/x#tail@example.test/repo.git',
    'https://[redacted]',
  ],
  [
    'text after an at sign in the query',
    'https://mirror.test/x?q=sample)@tail',
    'https://[redacted]',
  ],
  [
    'an apostrophe before an at sign in the query',
    "https://mirror.test/x?q=sample'@tail",
    'https://[redacted]',
  ],
  [
    'an apostrophe in the password',
    "https://ada:pa'ss@example.test/repo.git",
    'https://[redacted]',
  ],
  [
    'a space and an apostrophe in the password',
    "https://ada:pa'ss word@example.test/repo.git",
    'https://[redacted]',
  ],
  [
    'a space in the password',
    'https://ada:pa ss@example.test/repo.git',
    "https://example.test/repo.git':",
  ],
  [
    'a space after digits at the start of the password',
    'https://ada:123 pw@example.test/repo.git',
    "https://example.test/repo.git':",
  ],
  [
    'two spaces in a row in the password',
    'https://ada:pa  ss@example.test/repo.git',
    "https://example.test/repo.git':",
  ],
  [
    'a space after a colon-led digit run and a second space',
    'https://ada:123  pw@example.test/repo.git',
    "https://example.test/repo.git':",
  ],
  [
    'a double quote in the password',
    'https://ada:pa"ss@example.test/repo.git',
    'https://[redacted]',
  ],
])('#redactURLCredentials drops %s', (_name, url, expected) => {
  expect(redactURLCredentials(`unable to access '${url}': refused`)).toBe(
    `unable to access '${expected} refused`,
  );
});

test('#redactURLCredentials leaves text with no URL as it is', () => {
  expect(redactURLCredentials('the provider took over 10000 ms')).toBe(
    'the provider took over 10000 ms',
  );
});

test.each([
  ['a query and a fragment', 'https://example.test/repo.git?token=abc#frag'],
  ['a closing parenthesis in the query', 'https://example.test/repo.git?token=ab)cd'],
  ['punctuation that ends the query', "https://example.test/repo.git?token=abc.'"],
  ['punctuation that ends the fragment', 'https://example.test/repo.git#tok.,'],
])('#redactURLCredentials drops %s and the punctuation after it', (_name, url) => {
  expect(redactURLCredentials(`unable to access '${url}': refused`)).toBe(
    "unable to access 'https://example.test/repo.git refused",
  );
});

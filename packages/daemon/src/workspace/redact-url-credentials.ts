// A password may hold a space, so a `user:secret` that starts a URL and has no port reaches to the
// next `@`, as long as no `/`, `?` or `#` comes first.
const URL_PATTERN =
  /\b[a-z][a-z\d+.-]*:\/\/(?:[^\s/?#@]*:(?!\d+(?:[\s/?#]|$))[^\s/?#@]*(?:\s[^\s/?#@]+)*?\s[^\s/?#@]*@)?\S+/giu;

// Quotes and punctuation that end a URL in a log line, such as the `':` git puts after one.
const TRAILING_PUNCTUATION = /['"),.:;>\]]+$/u;

// A URL runs to the next whitespace, because a password may hold a quote. When a `/`, `?`, `#` or
// a quote comes before the last `@`, that `@` may end a password, so only the scheme stays.
export function redactURLCredentials(text: string): string {
  return text.replaceAll(URL_PATTERN, (found) => {
    const suffix = TRAILING_PUNCTUATION.exec(found)?.[0] ?? '';
    const match = found.slice(0, found.length - suffix.length);
    const schemeEnd = match.indexOf('://') + 3;
    const scheme = match.slice(0, schemeEnd);
    const at = match.lastIndexOf('@');

    if (at !== -1 && /[/?#'"]/u.test(match.slice(schemeEnd, at))) {
      return `${scheme}[redacted]${suffix}`;
    }

    const hostAndPath = match.slice(Math.max(at + 1, schemeEnd));
    const end = hostAndPath.search(/[?#]/u);

    // A query or fragment may end in punctuation that belongs to the secret, so drop the suffix.
    return end === -1
      ? `${scheme}${hostAndPath}${suffix}`
      : `${scheme}${hostAndPath.slice(0, end)}`;
  });
}

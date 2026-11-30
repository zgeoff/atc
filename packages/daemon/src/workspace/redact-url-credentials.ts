const URL_PATTERN = /\b[a-z][a-z\d+.-]*:\/\/[^\s'"<>]+/giu;

// Text bound for a log may hold a URL with a secret in it. This keeps its scheme, host and path.
// An `@` after a `/`, `?` or `#` may end a password that holds one, so only the scheme stays.
export function redactURLCredentials(text: string): string {
  return text.replaceAll(URL_PATTERN, (match) => {
    const schemeEnd = match.indexOf('://') + 3;
    const scheme = match.slice(0, schemeEnd);
    const at = match.lastIndexOf('@');

    if (at !== -1 && /[/?#]/u.test(match.slice(schemeEnd, at))) {
      return `${scheme}[redacted]`;
    }

    const hostAndPath = match.slice(Math.max(at + 1, schemeEnd));
    const end = hostAndPath.search(/[?#]/u);

    return `${scheme}${end === -1 ? hostAndPath : hostAndPath.slice(0, end)}`;
  });
}

const URL_PATTERN = /\b[a-z][a-z\d+.-]*:\/\/[^\s'"<>]+/giu;

// Text bound for a log may hold a URL that a provider or git printed: this keeps its scheme, host
// and path, and drops the parts that can carry a secret. A secret can hold any character, so it
// drops everything up to the last `@`, and everything from the first `?` or `#` after that.
export function redactURLCredentials(text: string): string {
  return text.replaceAll(URL_PATTERN, (match) => {
    const schemeEnd = match.indexOf('://') + 3;
    const hostAndPath = match.slice(Math.max(match.lastIndexOf('@') + 1, schemeEnd));
    const end = hostAndPath.search(/[?#]/u);

    return `${match.slice(0, schemeEnd)}${end === -1 ? hostAndPath : hostAndPath.slice(0, end)}`;
  });
}

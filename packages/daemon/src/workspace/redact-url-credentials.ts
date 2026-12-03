// A password may hold a space, a quote or an `@`, so a URL's end can't be found by parsing. When
// an `@` follows the URL on its line, everything up to the word that holds the last one goes.
export function redactURLCredentials(text: string): string {
  // The capture group keeps each line break, so a carriage return ends a line as a newline does.
  return text
    .split(/(?<lineBreak>\r\n|\r|\n)/u)
    .map((part, index) => (index % 2 === 0 ? redactLine(part) : part))
    .join('');
}

// A URL starts at any `scheme:`, slashes or not, or at a bare `//`. Whitespace ends it, as RFC 3986
// allows none in a URL. Only a well-known scheme may be followed by whitespace, so a `reason: text`
// in a log line does not start one.
const URL_START =
  /(?<![\w+.-])(?:(?:https?|ssh|git|ftps?|file):[/\\]*|[a-z][a-z\d+.-]*:[/\\]*(?=\S))|\/\/(?=\S)/giu;

function redactLine(line: string): string {
  let output = '';
  let cursor = 0;

  for (const found of line.matchAll(URL_START)) {
    const start = found.index;

    if (start < cursor) {
      continue;
    }

    const rest = line.slice(start);
    const [scheme] = found;
    const wordEnd = rest.search(/\s|$/u);
    const lastAt = rest.lastIndexOf('@');

    output += line.slice(cursor, start);

    if (lastAt > wordEnd) {
      const end = rest.slice(lastAt).search(/\s|$/u) + lastAt;

      output += `${scheme}[redacted]`;
      cursor = start + end;
      continue;
    }

    output += redactWord(rest.slice(0, wordEnd), scheme);
    cursor = start + wordEnd;
  }

  return output + line.slice(cursor);
}

// Quotes and punctuation that end a URL in a log line, such as the `':` git puts after one.
const TRAILING_PUNCTUATION = /['"),.:;>\]]+$/u;

// Punctuation after a query, a fragment or a redacted URL may belong to the secret, so it goes too.
function redactWord(word: string, scheme: string): string {
  // A password may end in punctuation, so the colon check reads the word before it is trimmed.
  const bareAuthority = word.slice(scheme.length).split(/[/\\?#@]/u)[0] ?? '';

  if (!word.includes('@') && /:(?!\d+$)/u.test(bareAuthority)) {
    return `${scheme}[redacted]`;
  }

  // The scheme's own colon is not trailing punctuation, so only the text after it is trimmed.
  const suffix = TRAILING_PUNCTUATION.exec(word.slice(scheme.length))?.[0] ?? '';
  const url = word.slice(0, word.length - suffix.length);
  const at = url.lastIndexOf('@');

  if (at !== -1 && /[/\\?#'"]/u.test(url.slice(scheme.length, at))) {
    return `${scheme}[redacted]`;
  }

  const hostAndPath = url.slice(Math.max(at + 1, scheme.length));
  const authority = hostAndPath.split(/[/\\?#]/u)[0] ?? '';

  // A `user:secret` whose `@` sits on a later line looks like a host with a port that isn't one.
  if (/:(?!\d*$)/u.test(authority)) {
    return `${scheme}[redacted]`;
  }

  const end = hostAndPath.search(/[?#]/u);

  return end === -1 ? `${scheme}${hostAndPath}${suffix}` : `${scheme}${hostAndPath.slice(0, end)}`;
}

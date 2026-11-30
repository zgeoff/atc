// A password may hold a space, a quote or an `@`, so a URL's end can't be found by parsing. When
// an `@` follows the URL on its line, everything up to the word that holds the last one goes.
export function redactURLCredentials(text: string): string {
  return text
    .split('\n')
    .map((line) => redactLine(line))
    .join('\n');
}

const URL_START = /\b[a-z][a-z\d+.-]*:\/\//giu;

function redactLine(line: string): string {
  let output = '';
  let cursor = 0;

  for (const start of [...line.matchAll(URL_START)].map((match) => match.index)) {
    if (start < cursor) {
      continue;
    }

    const rest = line.slice(start);
    const schemeEnd = rest.indexOf('://') + 3;
    const scheme = rest.slice(0, schemeEnd);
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
  const suffix = TRAILING_PUNCTUATION.exec(word)?.[0] ?? '';
  const url = word.slice(0, word.length - suffix.length);
  const at = url.lastIndexOf('@');

  if (at !== -1 && /[/?#'"]/u.test(url.slice(scheme.length, at))) {
    return `${scheme}[redacted]`;
  }

  const hostAndPath = url.slice(Math.max(at + 1, scheme.length));
  const end = hostAndPath.search(/[?#]/u);

  return end === -1 ? `${scheme}${hostAndPath}${suffix}` : `${scheme}${hostAndPath.slice(0, end)}`;
}

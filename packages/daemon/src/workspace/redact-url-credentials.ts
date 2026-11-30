const URL_PATTERN = /\b[a-z][a-z\d+.-]*:\/\/[^\s'"<>)]+/giu;

// Text bound for a log may hold a URL that a provider or git printed: this keeps its scheme, host
// and path, and drops the parts that can carry a secret.
export function redactURLCredentials(text: string): string {
  return text.replaceAll(URL_PATTERN, (match) => {
    const url = URL.parse(match);

    if (url === null) {
      return '<url>';
    }

    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';

    return url.href;
  });
}

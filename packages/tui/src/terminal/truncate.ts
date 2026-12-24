export function truncate(text: string, max: number): string {
  // oxlint-disable-next-line no-control-regex -- stripping ANSI/newline control bytes is the point
  const clean = text.replaceAll(/[\r\n\u001B]+/gu, ' ');

  if (max <= 0) {
    return '';
  }

  if (clean.length <= max) {
    return clean;
  }

  // a cut through a character outside the BMP leaves half of it, which a terminal draws as �
  const cut = clean.slice(0, Math.max(0, max - 1)).replace(/[\u{D800}-\u{DBFF}]$/u, '');

  return `${cut}…`;
}

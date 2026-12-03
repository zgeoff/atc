export function encodeStatusText(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

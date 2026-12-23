export function parseProcedure(url: string): string {
  return new URL(url).pathname.split('/').slice(-2).join('/');
}

export function toProcedureURL(url: string, procedure: string): string {
  const target = new URL(url);

  target.pathname = target.pathname.replace(/[^/]+\/[^/]+$/u, () => procedure);

  return target.href;
}

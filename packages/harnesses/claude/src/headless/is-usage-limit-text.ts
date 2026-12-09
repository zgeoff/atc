// Claude Code writes an API error's text after an "API Error: " lead in a result.
const API_ERROR_LEAD = /^API Error:\s*/u;

export function isUsageLimitText(text: string, usageLimitPrefixes: readonly string[]): boolean {
  const message = text.trim().replace(API_ERROR_LEAD, '');

  return usageLimitPrefixes.some((prefix) => message.startsWith(prefix));
}

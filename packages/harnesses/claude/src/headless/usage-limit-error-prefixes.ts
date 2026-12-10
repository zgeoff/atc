// The leads of the errors Claude Code writes when the account behind the model hit its usage
// limit, as the Claude Agent SDK 0.3.316 exports them in USAGE_LIMIT_ERROR_PREFIXES.
export const USAGE_LIMIT_ERROR_PREFIXES: readonly string[] = [
  "You've hit your",
  "You've reached your",
  "You're out of usage credits",
  'Your org is out of usage · add funds to continue',
  'Your org is out of usage · contact your admin',
  "Your seat type doesn't include usage credits",
  "Your seat type doesn't include usage",
  'Your usage allocation has been disabled by your admin',
  "Your group's usage limit is set to $0",
  'Fable 5 requires usage credits',
  "You're out of extra usage",
  "Your seat type doesn't include extra usage",
];

interface ClaudeRateLimitInfo {
  readonly status: string;
  readonly overageStatus?: string | undefined;
}

// A plan's limit that extra usage still covers lets the request through, so only a rejection with
// no extra usage to fall back on stops the turn.
export function isUsageLimitEvent(info: ClaudeRateLimitInfo): boolean {
  return (
    info.status === 'rejected' &&
    info.overageStatus !== 'allowed' &&
    info.overageStatus !== 'allowed_warning'
  );
}

import type { AuthBinding } from './build-auth-binding';

// A binding that selects a github-app profile needs a broker that reads grant scopes, even when
// the session's workspace gave the profile no repo to grant.
export function isScopedBinding(binding: Pick<AuthBinding, 'secrets' | 'takesHostRepo'>): boolean {
  return (
    binding.takesHostRepo !== null || binding.secrets.some((secret) => secret.scope !== undefined)
  );
}

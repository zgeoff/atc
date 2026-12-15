import type { AuthBinding } from './build-auth-binding';

// A binding that selects a github-app profile needs a broker that reads grant scopes, even when
// the session's workspace gave the profile no repo to grant.
export function isScopedBinding(
  binding: Pick<AuthBinding, 'secrets' | 'takesSessionRepo'>,
): boolean {
  return binding.takesSessionRepo || binding.secrets.some((secret) => secret.scope !== undefined);
}

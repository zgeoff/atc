export type AuthProfile = CustomAuthProfile | GitHubAuthProfile | GitHubAppAuthProfile;

interface CustomAuthProfile {
  readonly name: string;

  readonly secret: string;

  readonly kind: 'custom' | 'oauth';
  readonly host: string;
  readonly header: string;

  readonly scheme: 'bearer' | 'raw';
  readonly env: Readonly<Record<string, string>>;

  readonly telemetry?: { readonly logs: boolean };

  readonly dependencies: readonly string[];
}

interface GitHubAuthProfile {
  readonly name: string;
  readonly secret: string;
  readonly kind: 'github';
  readonly env: Readonly<Record<string, string>>;
  readonly dependencies: readonly string[];
}

// The secret holds one role's permissions; `repos` picks the repos each grant of it covers.
interface GitHubAppAuthProfile {
  readonly name: string;
  readonly secret: string;
  readonly kind: 'github-app';
  readonly repos: 'session' | 'all';
  readonly env: Readonly<Record<string, string>>;
  readonly dependencies: readonly string[];
}

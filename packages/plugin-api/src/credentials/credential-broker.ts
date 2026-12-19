export interface CredentialBroker {
  readonly hostPrefix: string;

  readonly getHostName: (hostKey: string) => string;

  readonly describe: {
    readonly name: string;
    readonly renewSecret?: (secret: string, kind: BrokerSecretKind) => string;
    readonly upgrade?: string;
  };

  readonly verifyVersion: () => Promise<void>;

  readonly readIdentity: () => Promise<BrokerIdentity>;

  readonly readSecrets: () => Promise<readonly BrokerSecret[]>;

  // Rejects with `too_old`, naming the missing feature, when the broker would drop a grant's
  // scope unread and grant every repo.
  readonly verifyGrantScopes: () => Promise<void>;

  readonly readGrants: (hostName: string) => Promise<readonly string[]>;

  readonly readGrantDetails: (hostName: string) => Promise<readonly BrokerGrant[]>;

  // A scope goes only with a github-app secret. Granting it again replaces the scope and the
  // filter the grant held, with no filter when none is given.
  readonly createGrant: (
    hostName: string,
    secret: string,
    scope?: BrokerGrantScope,
    filter?: BrokerGrantFilter,
  ) => Promise<void>;

  readonly removeGrant: (hostName: string, secret: string) => Promise<boolean>;

  readonly readHost: (hostName: string) => Promise<BrokerHost | null>;

  readonly createHost: (hostKey: string) => Promise<BrokerHost>;

  readonly destroyHost: (hostKey: string) => Promise<void>;
}

export interface BrokerIdentity {
  readonly name: string;
  readonly scope: 'read' | 'exec' | 'manage';

  readonly hosts: readonly string[] | null;

  readonly grantable: readonly string[];
}

// The repos a grant of a github-app secret covers: the account that owns them, and their bare names
// inside it, or every repo the App's installation on that account covers. The broker finds the
// installation from the owner.
export interface BrokerGrantScope {
  readonly kind: 'github-app';
  readonly owner: string;
  readonly repositories: 'all' | readonly string[];
}

// The requests a grant's credential goes with; the broker sends it with no others.
export interface BrokerGrantFilter {
  readonly methods?: readonly string[];
  readonly paths?: readonly string[];
}

export interface BrokerGrant {
  readonly secret: string;
  readonly scope: BrokerGrantScope | null;
  readonly filter: BrokerGrantFilter | null;
}

export interface BrokerSecret {
  readonly name: string;
  readonly kind: BrokerSecretKind;
  readonly rules: readonly BrokerSecretRule[];

  readonly oauth?: BrokerOAuthState;
}

export type BrokerSecretKind =
  | 'anthropic'
  | 'custom'
  | 'github'
  | 'github-app'
  | 'npm'
  | 'oauth'
  | 'static';

export interface BrokerSecretRule {
  readonly host: string;
  readonly header: string;
  readonly scheme: 'basic' | 'bearer' | 'raw';
  readonly user?: string;
}

interface BrokerOAuthState {
  readonly status: 'pending' | 'ready' | 'needs_login';

  readonly idClaims: Readonly<Record<string, unknown>> | null;
}

export interface BrokerHost {
  readonly id: string;
  readonly name: string;
}

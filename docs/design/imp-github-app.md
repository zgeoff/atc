# A GitHub App token per imp session

- **Status:** draft

An agent on an imp needs to clone, push, open pull requests and read issues on the repos its step
works on, and nothing else. The imp broker holds a GitHub App's private key as a `github-app` secret
and mints installation tokens itself. A guest never holds the token: the broker sets it on requests
to the hosts of the `github` preset. From impd 9.0.0, a grant of a `github-app` secret carries a
scope, the repos its tokens cover, and the secret holds the permissions, so one secret is one role.
A token scoped this way limits git, REST and GraphQL alike, so `gh pr` and `gh issue` work. Have the
imp provider grant the profile's secret to each session's imp, scoped to the repos the profile
names.

It stands apart from [headless sessions](./headless-sessions.md): a terminal session and a headless
one get the same grant. Once the owner approves it, build it from this doc.

```mermaid
flowchart LR
  provider[imp provider] -->|"createGrant with the scope"| broker[imp broker]
  agent[agent in the imp] -->|"git, REST and GraphQL calls"| broker
  broker -->|"installation token for the scope's repos"| github[GitHub]
```

## Contracts

An auth profile gains the kind `github-app`, beside `custom`, `oauth` and `github`. When a session's
agent entry selects a `github-app` profile, the imp provider grants its secret to the session's imp
with a scope from the profile's `repos`, and removes the grant when the imp goes. A grant is the
imp's, and every session on one imp shares it. Today's `createGrant` in the imp client sends no
scope, so add `scope` to that call.

```jsonc
// atc config. …existing fields
"authProfiles": {
  // each names impd's github-app secret for one role; impd holds the role's permissions
  "github-read": { "secret": "gh-read", "kind": "github-app", "repos": "all" },
  "github-build": { "secret": "gh-build", "kind": "github-app" } // repos defaults to "session"
},
"agents": {
  "claude-triage": { "auth": { "profiles": ["claude", "github-read"] } },
  "claude-build": { "auth": { "profiles": ["claude", "github-build"] } }
}
```

```ts
// @atc/plugin-api: …existing kinds
interface GitHubAppAuthProfile {
  readonly name: string;
  readonly secret: string; // impd's github-app secret: one role, with its own permissions
  readonly kind: 'github-app';
  readonly repos: 'session' | 'all'; // the session's own repo, or every repo the installation covers
  readonly env: Readonly<Record<string, string>>;
  readonly dependencies: readonly string[];
}
```

- atc takes the profile's hosts and headers from impd when a session launches, as it does for a
  `github` profile, and carries no map of GitHub permissions.
- The provider sends `scope: { kind: 'github-app', repositories: 'all' }` for `repos: 'all'`, and
  `repositories: ['<repo>']` for `repos: 'session'`, with the repo name written as the session's
  remote URL writes it. It sends `filter: null`, which clears any filter an earlier grant left.

## Constraints

- A grant belongs to the imp, so a `session` scope names the repo of the session that readied the
  imp. A child session shares its parent's imp only when its repo is the same, and gets an imp of
  its own otherwise.
- A launch that selects a `github-app` profile fails, naming impd's missing `grantScopes` feature,
  when impd's `system.features` lacks it. atc requires impd 9.0.0 for `github-app` profiles.
- A rebind reads the imp's grants with `grants.details`, which returns each grant's scope and
  filter, and grants the secret again when the held scope differs from the one the profile gives, or
  the grant holds a filter.
- A session whose workspace has no GitHub repo gets no grant from a `session` profile.
- atc accepts any pairing of a role and `repos`, a write role with `all` included: the owner writes
  that config.
- A grant the provider makes for a session is removed when the session's imp is destroyed, and a
  grant left by a crash is removed at the next start of that imp.

## Builder decides

- Where the provider reads the session's remote URL, and how it parses the repo name.
- Test layout.

## Decisions

- An imp session gets its GitHub access from a GitHub App through the imp broker. Each role is its
  own impd secret with its own permissions, and each grant is scoped to the session's repo or to
  every repo, as its profile says.
- The grant has no bearing on a session's permission mode, which the agent entry or the spawn sets,
  as [headless sessions](./headless-sessions.md#the-permission-mode) says.

## Designer's calls and assumptions

- **A profile's `repos` defaults to `session`,** the narrower scope, so a profile that leaves it out
  never reaches every repo.

## Accepted risks

- **A `session` scope names the repo without its owner,** because the installation fixes the owner.
  A session whose remote's owner isn't the installation's gets a token for a same-named repo of the
  installation's owner, or none. It reaches the owner as git or `gh` calls that fail with 403 or 404
  in that session; he puts it right by selecting a profile whose secret's installation covers that
  owner.

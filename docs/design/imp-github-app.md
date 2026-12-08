# A GitHub App token per imp session

- **Status:** draft

An agent on an imp needs to clone, push and open pull requests on its session's repo, and nothing
else. The imp broker holds a GitHub App's private key as a `github-app` secret and mints
installation tokens itself. A guest never holds the token: the broker sets it on requests to the
hosts of the `github` preset, and a grant can be narrowed to methods and paths. Have the imp
provider grant that secret to each session's imp, narrowed to the session's own repo.

It stands apart from [headless sessions](./headless-sessions.md): a terminal session and a headless
one get the same grant. Once the owner approves it, build it from this doc.

```mermaid
flowchart LR
  provider[imp provider] -->|"createGrant with the repo filter"| broker[imp broker]
  agent[agent in the imp] -->|"git and REST calls"| broker
  broker -->|"installation token, on the repo's paths only"| github[GitHub]
```

## Contracts

An auth profile gains the kind `github-app`, beside `custom`, `oauth` and `github`. When a session's
agent entry selects a `github-app` profile, the imp provider grants its secret to the session's imp
with a filter narrowed to the session's repo, and removes the grant when the imp goes. A grant is
the imp's, and every session on one imp shares it. Today's `createGrant` in the imp client sends no
filter, so add the filter to that call.

```jsonc
// atc config. …existing fields
"authProfiles": {
  "github": { "secret": "fleet-app", "kind": "github-app" } // impd's github-app secret
},
"agents": {
  "claude": { "auth": { "profiles": ["claude", "github"] } }
}
```

- A `github-app` profile holds `secret`, `kind` and `dependencies` only, as a `github` profile does,
  and atc takes its hosts and headers from impd when a session launches.
- The provider grants the secret only for the session's own repo, with these paths and no `methods`,
  since git needs GET and POST and the REST API needs PATCH and DELETE too:
  `/repos/<owner>/<repo>/**`, `/<owner>/<repo>.git/**`, `/<owner>/<repo>/info/refs`,
  `/<owner>/<repo>/git-upload-pack` and `/<owner>/<repo>/git-receive-pack`. The owner and repo are
  written exactly as the session's remote URL writes them. One filter covers every host of the
  `github` preset.

## Constraints

- A grant belongs to the imp, so its repo is the repo of the session that readied the imp. A child
  session shares its parent's imp only when its repo is the same, and gets an imp of its own
  otherwise.
- A rebind always grants a `github-app` secret again with the imp's repo filter, even when the imp
  holds it: the broker's `readGrants` gives grant names, not their filters.
- The grant refuses `/graphql`, so `gh pr` and `gh issue` fail with 403 in a session; `gh api` on
  REST paths and git work.
- A session whose workspace has no GitHub repo gets no grant.
- The provider never grants the secret without the repo filter.
- A grant the provider makes for a session is removed when the session's imp is destroyed, and a
  grant left by a crash is removed at the next start of that imp.

## Builder decides

- Where the provider reads the session's remote URL, and how it parses the owner and repo.
- Test layout.

## Decisions

- An imp session gets its GitHub access from a GitHub App through the imp broker, with each
  session's grant scoped to its own repo.
- The grant has no bearing on a session's permission mode, which the agent entry or the spawn sets,
  as [headless sessions](./headless-sessions.md#the-permission-mode) says.

## Designer's calls and assumptions

- **The broker facts here come from the
  [agent session facts spike](https://github.com/zgeoff/atc/tree/spike/agent-session-facts/docs/design/headless-sessions/spikes/agent-session-facts),**
  run against the broker code with no live GitHub App. Before building, clone and push from an imp
  through the filtered grant. When git paths can't be narrowed, the provider refuses a launch that
  selects a `github-app` profile until they can.

## Open questions

- **For the owner: how a session's agent reaches pull requests and issues.** `gh pr` and `gh issue`
  call `/graphql`, which names the repo in the request body, so no path filter can scope it. The
  options are agents on git and `gh api` REST paths only; a grant that adds `/graphql`, which then
  reaches every repo the installation covers; or one App installation per repo, so the token itself
  covers one repo. Until it is settled, the grant refuses `/graphql`.

## Accepted risks

None.

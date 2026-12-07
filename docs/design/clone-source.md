# Clone workspaces from a source near the target

- **Status:** draft

For a session on an imp target, atc clones the workspace inside the new imp, from the repo's own
URL. On one imp host, over 17 spawns, the ref lookup and that clone took a median 7.4 s of a 9.4 s
spawn. An execution provider can now name a closer copy of the repo, such as a mirror on the same
host, and atc clones from that copy in place of the ref lookup and the clone from GitHub. The imp
provider gets that copy from a mirror service, a separate program that atc reaches through an oRPC
contract that atc publishes. A prototype on one imp host did the same work in about 2.9 s: a mirror
fetch of 0.8 s, a blobless clone of 0.5 s and a checkout of 1.6 s.

Once the owner approves this design, build each part below from it. Read
[workspaces](../architecture/execution/workspaces.md) for today's clone, which this design changes.

```mermaid
flowchart LR
  spawn[spawn] -->|"cloneSource"| provider[imp provider]
  provider -->|"oRPC fetch"| service[mirror service]
  service -->|"url, sha, branch"| provider
  provider -->|"CloneSource"| spawn
  spawn -->|"guest clone from the url"| imp[imp]
  imp -->|"origin set to the repo's URL"| origin[the repo's own host]
```

## Parts

| Order | Part                                                                                        |
| ----- | ------------------------------------------------------------------------------------------- |
| 1     | the mirror contract in `@atcx/contract`                                                     |
| 2     | the `cloneSource` hook on `ExecutionProvider`, and the guest clone from the source it names |
| 3     | the `cloneMirror` imp target option, and the imp provider's mirror client                   |

Each part ships alone. atc clones on a target as it does today until the target's config sets
`cloneMirror`.

## Contracts

### The provider hook

```ts
const source = await provider.cloneSource?.({
  url: 'https://github.com/example-org/widgets',
  ref: 'main',
});
// → { ok: true, url: 'git://169.254.77.1:9418/github.com/example-org/widgets.git',
//     sha: '68f947421…', branch: 'main' }

// plugin-api, ExecutionProvider. …existing fields
readonly cloneSource?: (request: CloneSourceRequest) => Promise<CloneSource | NoCloneSource>;

// plugin-api
interface CloneSourceRequest {
  readonly url: string; // the source's clone URL, as resolveRemoteRef takes it
  readonly ref: string;
  readonly sha?: string; // the source's pinned commit
}
interface CloneSource {
  readonly ok: true;
  readonly url: string; // reachable from every host the provider makes; scheme git, http or https
  readonly sha: string; // a commit-ID ref, else the pinned commit, else the ref's commit
  readonly branch: string | null; // as ResolvedRef sets it
}
interface NoCloneSource {
  readonly ok: false;
  readonly reason: string; // for the daemon's log
}
```

### The mirror contract

atc publishes the contract, and a mirror service implements it. After the service brings its copy of
the repo up to date, it resolves the ref by the rules `resolveRemoteRef` uses.

```ts
const result = await client.fetch({ url: 'https://github.com/example-org/widgets', ref: 'main' });
// → { ok: true, url: 'git://169.254.77.1:9418/github.com/example-org/widgets.git',
//     sha: '68f947421…', branch: 'main' }

// @atcx/contract, subpath ./clone-mirror
export const cloneMirrorContract = {
  fetch: oc
    .input(z.object({ url: z.string(), ref: z.string(), sha: z.string().optional() }))
    .output(
      z.discriminatedUnion('ok', [
        z.object({
          ok: z.literal(true),
          url: z.string(),
          sha: z.string(),
          branch: z.string().nullable(),
        }),
        z.object({ ok: z.literal(false), reason: z.string() }),
      ]),
    ),
};
```

### The imp target option

```json
{
  "targets": {
    "imp-host": {
      "provider": "imp",
      "cloneMirror": { "socket": "/run/clone-mirror/rpc.sock" }
    }
  }
}
```

- `socket` is the path of the Unix socket a mirror service listens on. The client speaks oRPC's RPC
  protocol over it, through `RPCLink`. The client treats an answer it cannot read, such as one from
  a service on another major version of oRPC, as an answer with no clone source.

## Constraints

### Where the daemon asks for a source

- The daemon calls `cloneSource` only where it clones on the target today, which is when the
  provider sets `cloneOnTarget`, the source is git, and the source has no credential.
- The daemon calls `cloneSource` inside the `resolve-ref` step, with a 10 s limit, and skips
  `resolveRemoteRef` when the call returns a `CloneSource` that passes the checks below.
- The daemon also calls `cloneSource` when the source pins a commit or its ref is a commit ID,
  because the closer copy still speeds the clone.
- For a provider with no `cloneSource`, the daemon clones as it does today.

### The checks on a `CloneSource`

The daemon uses a `CloneSource` only when each of these holds:

- `sha` matches `COMMIT_ID_PATTERN`. When the ref is a commit ID, `sha` equals it. Otherwise, when
  the source pins a commit, `sha` equals the pinned commit.
- `branch` is null when the ref is a commit ID. Otherwise it is null or a valid branch name with no
  `refs/` prefix, as `findRemoteRef` gives it.
- `url` has a `git://`, `http://` or `https://` scheme, no user name or password, and no query or
  fragment.

### What happens on each failure

On a failure, the spawn takes today's path: `resolveRemoteRef`, then a guest clone from the source's
own URL, then an upload from the daemon when that clone fails. That path reports a missing ref as
`ref_not_found`. When a clone from an accepted `CloneSource` URL fails, the fallback skips
`resolveRemoteRef` and keeps the accepted commit. The spawn of a repo with submodules or LFS files
still fails as it does today, with no fallback.

| Failure                                                                                                 | Outcome                                                                                                                        |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `cloneSource` returns `NoCloneSource`, throws, or takes longer than 10 s                                | today's path                                                                                                                   |
| the `CloneSource` fails a check above                                                                   | today's path                                                                                                                   |
| the guest clone from the `CloneSource` URL fails for any reason but submodules or LFS, or its run fails | the guest empties the workspace, then clones the accepted `sha` from the source's own URL, with today's upload when that fails |
| the clone from the `CloneSource` URL holds submodules or LFS files                                      | the spawn fails as it does today, with no fallback                                                                             |

- The daemon logs each fallback with the session ID and its reason. It strips any user name,
  password, query or fragment from a URL in the reason before it logs it.
- The daemon times the clone from the `CloneSource` URL as a step of its own. A fallback clone runs
  in today's `guest-clone` step.

### The guest clone

- The guest clone script takes two URLs: the one it clones from, and the source's own URL, which it
  sets as `origin`'s URL. Today both are the source's own URL.
- For a clone from the `CloneSource` URL, `GIT_ALLOW_PROTOCOL` is the operator's `gitTransports`
  without ssh, as today, plus the `CloneSource` URL's scheme. The guest allows the scheme whatever
  `gitTransports` holds, because the operator configured the provider that named the URL. The
  source's own URL must still pass today's check against `gitTransports`.
- The clone keeps no remote and no config value that holds the `CloneSource` URL. git fetches a
  later missing blob from `origin`.
- The guest checks out `<sha>^{commit}`, then fails the clone unless `HEAD` equals `sha`. A ref
  named like a commit ID would otherwise win over the commit. The daemon's upload path checks out
  the accepted `sha` the same way, and compares `HEAD` with it too.
- The script's blobless clone, its checks and its cleanup stay as they are.

### The imp provider's client

- The imp provider defines `cloneSource` only when its target sets `cloneMirror`.
- The client passes the request to `fetch`, returns the service's answer as it came, and gives up
  after 10 s. It returns a service's `ok: false` as `NoCloneSource`, with the service's reason.
- The client sends no credential. The operator puts the socket where only the daemon can connect and
  only the service can listen, and trusts the service as the daemon trusts `git ls-remote`.

## Decisions

- **The provider names the source.** Only the provider knows what its hosts can reach. One hook fits
  a mirror on an imp host, a cache near a sprite and a bare repo beside a local daemon.
- **The mirror is a separate service.** It needs storage, upkeep and a server that hosts reach, and
  those belong to whoever runs the hosts. atc owns only the contract and the client.
- **The source's answer replaces the ref lookup.** A mirror that fetches before it answers is as
  current as `git ls-remote`, and its fetch took 0.8 s against a median 0.85 s for the lookup.
- **Clone blobless, as today.** A shallow clone from a mirror saves about 0.6 s, but leaves the
  agent no history for `git log`, `blame` or a rebase.
- **A failed source falls back to today's path.** A missing ref then fails on today's path with
  today's error, and the spawn never depends on the mirror being up. A source that refuses the
  connection costs a spawn almost nothing, and one that hangs costs up to 10 s. A repo with
  submodules or LFS files fails the spawn at once, because the fallback clone would hold them too.

- **The operator trusts the provider's source.** A provider's source could point the guest at any
  `git`, `http` or `https` host. The checks on a `CloneSource` keep credentials out of the URL and
  the commit fixed, so git refuses content that doesn't match the `sha`. A wrong source can only
  fail the clone or name the wrong commit for a ref, as a wrong `git ls-remote` answer could.

## Builder decides

- How the guest clone tells the daemon that a failure falls back: a new exit code, or another result
  field.
- Whether `CloneSourceRequest` takes an `AbortSignal`.
- The names of internal functions and files, and the wording of each log line.

## Out of scope

- The mirror service itself: its storage, its upkeep and how hosts reach it.
- A `cloneSource` for the sprites and local providers. The local provider clones on the daemon's
  host, so a local mirror needs a change to that path too.
- Sources with a credential, which the daemon clones on its own host.

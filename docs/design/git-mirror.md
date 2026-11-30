# Clone workspaces from a git mirror on the imp host

- **Status:** draft

A session on an imp target clones its workspace from GitHub inside the new imp. On geoffcloud, over
17 spawns, the ref lookup and that clone take a median 7.4 s of a 9.4 s spawn. The daemon keeps a
bare mirror of each public GitHub repo on the imp host, fetches into it in place of the ref lookup,
and the imp clones from the mirror over its bridge to the host. A prototype on geoffcloud, 3 runs
each, did the same work in about 2.9 s: a host fetch of 0.8 s, a blobless clone from the mirror of
0.5 s, and a checkout of 1.6 s. A typical spawn then takes about 5 s in place of 9.4 s. The owner
approves the design, and the builder of each part below starts from it.

## Shape

```mermaid
flowchart LR
  github[GitHub] -->|"isolated anonymous fetch"| mirror[(bare mirror on the host)]
  spawn[spawn] -->|"fetchMirror"| mirror
  mirror -->|"git daemon on imp-host's network"| clone[blobless clone and checkout in the imp]
  clone -->|"origin set to GitHub"| github
```

## Parts

Three repos each build one part. Each part works alone, and the mirror turns on only when the last
step sets `gitMirror`.

| Order | Repo  | Part                                                                                      |
| ----- | ----- | ----------------------------------------------------------------------------------------- |
| 1     | impz  | `IMP_HOST_TCP_PORTS`: imp-host's network setup accepts the listed ports from imps         |
| 2     | atc   | the `gitMirror` target option, the mirror fetch, the mirror's upkeep, and the guest clone |
| 3     | cloud | the `git daemon` unit, the impd setting, and `gitMirror` on the geoffcloud target         |

Three values cross the parts: the port, the mirror directory and the path under it. cloud keeps the
port and the directory in its topology package, and passes the same values to impd, the `git daemon`
unit and the atc target.

## Contracts

An operator turns the mirror on in the config of an imp target whose daemon runs on the imp host:

```json
{
  "targets": {
    "geoffcloud": {
      "provider": "imp",
      "gitMirror": { "dir": "/var/lib/atc-daemon/git-mirrors", "port": 9418 }
    }
  }
}
```

- `dir` is an absolute directory on the daemon's host. The daemon owns everything under it, and the
  daemon refuses a config in which two targets name the same `dir`.
- `port` is the TCP port of the `git daemon` that serves `dir` to imps, from 1 to 65535.

The imp provider passes the option on, beside `cloneOnTarget`:

```ts
// plugin-api, ExecutionProvider. …existing fields
readonly gitMirror?: { readonly dir: string; readonly port: number };
```

When a target has a mirror, the daemon's workspace module calls `fetchMirror` in place of
`resolveRemoteRef`, in the step named `resolve-ref`:

```ts
const result = await fetchMirror({
  dir: '/var/lib/atc-daemon/git-mirrors',
  url: 'https://github.com/zgeoff/nixie',
  ref: 'main',
});
// → { ok: true, sha: '68f947421…', branch: 'main', path: 'github.com/zgeoff/nixie.git' }

// daemon workspace module. ResolvedRef and RefRefusal are resolveRemoteRef's result types.
interface MirrorRequest {
  readonly dir: string;
  readonly url: string;
  readonly ref: string;
  readonly sha?: string; // the source's pinned commit, as resolveRemoteRef takes it
}
type MirrorRef = ResolvedRef & { readonly path: string }; // relative to dir
type NoMirror = { readonly ok: false; readonly code: 'no_mirror'; readonly reason: string };
// fetchMirror(request: MirrorRequest): Promise<MirrorRef | RefRefusal | NoMirror>
```

The guest clone takes the mirror beside the repo's own URL:

```ts
// daemon workspace module, GuestCloneRequest. …existing fields
readonly mirror?: { readonly port: number; readonly path: string };
```

impd opens host ports to imps through one setting:

```sh
IMP_HOST_TCP_PORTS=9418   # comma-separated; empty by default
```

## Constraints

### What happens on each failure

Each failure but one leaves the spawn on the path a target with no mirror takes: `resolveRemoteRef`,
then a clone from the repo's own URL. A ref that the freshly fetched mirror lacks fails the spawn
with `ref_not_found`, as `resolveRemoteRef` would.

| Failure                                                       | Outcome                                                               |
| ------------------------------------------------------------- | --------------------------------------------------------------------- |
| the URL isn't `https://github.com/<owner>/<repo>`             | `no_mirror`                                                           |
| the repo has no mirror yet                                    | `no_mirror`, and a background clone starts                            |
| the fetch, with any wait for another fetch, passes 10 s       | `no_mirror`                                                           |
| the fetch fails with a missing repo or an auth demand         | `no_mirror`, and the daemon removes the mirror                        |
| the fetch fails any other way                                 | `no_mirror`                                                           |
| a pinned commit is missing from the mirror                    | `no_mirror`                                                           |
| the ref is missing from the mirror and the source pins no sha | `ref_not_found`, as `resolveRemoteRef` returns                        |
| any step of the guest's mirror clone or checkout fails        | the guest clones from the repo's own URL, and reports the mirror fail |

The daemon logs each `no_mirror` reason and each guest mirror failure with the session ID.

### Which repos the daemon mirrors

- The daemon mirrors only a source it clones on the target: a git source with no credential.
- The clone URL matches `https://github.com/<owner>/<repo>`, with an optional `.git`, where
  `<owner>` matches `[A-Za-z0-9-]{1,39}` and `<repo>` matches `[A-Za-z0-9._-]{1,100}` and is neither
  `.` nor `..`.
- The mirror's path is `github.com/<owner>/<repo>.git`, in lower case.

### The host fetch

- Every mirror fetch and clone runs with an allowlisted environment: `PATH`, an empty temporary
  `HOME`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_TERMINAL_PROMPT=0`. It
  passes `-c credential.helper= -c core.askPass= -c core.hooksPath=/dev/null` and `--template=`, and
  allows the https protocol alone. A repo that needs auth fails, so the mirror never holds a repo
  that an imp couldn't fetch anonymously.
- The mirror holds `refs/heads/*` and `refs/tags/*` alone, and each fetch prunes refs the upstream
  deleted.
- After a fetch prunes a ref, the daemon expires the mirror's unreachable objects within 24 hours.
- One fetch runs per mirror at a time, through a lock in the daemon's process. A spawn that finds a
  fetch running waits for it inside its 10 s, then runs its own.
- After the fetch, the daemon resolves the ref from the mirror's refs and the pinned sha by the
  rules `resolveRemoteRef` uses. When the ref is a commit ID, the daemon fetches, then checks that
  the mirror holds the commit.

### The mirror's upkeep

- A background clone makes a bare repo in a staging directory under `dir`, sets the fetch refspecs
  to `refs/heads/*` and `refs/tags/*`, and fetches. When it succeeds, the daemon renames it into
  place, then writes `git-daemon-export-ok` into it. The `git daemon` serves only a directory that
  holds that file. The daemon removes leftover staging directories at startup.
- One background clone runs at a time. It has 10 minutes. It stops at 2 GiB, and the daemon then
  skips that repo for 7 days.
- The daemon starts no background clone while the mirrors under `dir` total 10 GiB or more.
- A mirror sets `uploadpack.allowFilter=true`. It never holds `objects/info/alternates`, and nothing
  under `dir` is a symlink.
- The daemon writes directories with mode 0755 and files with mode 0644, so the `git daemon`'s user
  can read them.
- Every hour, the daemon checks each mirror's repo with an isolated anonymous `git ls-remote`, and
  removes the mirror when the repo is missing or demands auth.
- The daemon removes a mirror that no spawn has used for 30 days, holding the mirror's lock while it
  does.

### The guest clone

- The guest reads its default gateway, makes a blobless clone (`--filter=blob:none`) of
  `git://<gateway>:<port>/<path>` as `origin`, checks out the resolved commit, then sets `origin`'s
  URL to the repo's own URL. The clone keeps no remote that names the mirror, so the session never
  reads the mirror after its checkout.
- The daemon adds `git` to the guest's allowed protocols for the mirror clone and checkout alone.

### The server

- The `git daemon` listens on IPv4 alone, serves `dir` as its base path, and enables neither
  `receive-pack` nor `upload-archive`.
- The `git daemon` runs as a user with no write access to `dir`, in a sandbox that shows it `dir`
  read-only and no other host data. It trusts `dir` through `safe.directory`, and restarts whenever
  imp-host's container does.
- imp-host accepts each port in `IMP_HOST_TCP_PORTS` only on `imp*` interfaces, and drops it on
  every other interface, for both IPv4 and IPv6.
- `IMP_HOST_TCP_PORTS` lists only ports that the `git daemon` unit holds.

## Decisions

- **A mirror on the host, not a forked cache imp.** A fork of a stopped imp that holds the repo took
  about 1.1 s, and the checkout after it read every file cold, for about 3–3.5 s in total and a
  cache imp per repo.
- **The daemon fetches into the mirror in place of the ref lookup.** The fetch takes about as long
  as `git ls-remote`, 0.85 s median, so the mirror is current at each spawn and needs no timer.
- **Blobless from the mirror, not shallow.** A shallow clone saves about 0.6 s but leaves the agent
  no history for `git log`, `blame` or a rebase.
- **`git://` on the bridge, with no auth.** The isolated anonymous fetch and the hourly check keep
  each mirror to a repo that is public, so a reader learns nothing it couldn't fetch from GitHub,
  give or take an hour. Objects of a pruned ref stay up to 24 hours, and each was public when the
  mirror fetched it.
- **impd opens a list of host ports, not a git port.** impd stays unaware of git, and the next host
  service needs no impd change.

## Builder decides

- How the guest reports a mirror failure to the daemon: a marker line on stderr, or another exit
  code.
- How the daemon records each mirror's last use.
- Which unit runs the `git daemon`: a container that shares imp-host's network, or a unit that
  enters its namespace.
- The names of internal functions and files, and the wording of each log line.

## Out of scope

- Private repos, and repos on a host other than github.com. They take the path with no mirror.
- The auth-binding step of a spawn, which has its own work.

# Workspaces

A workspace is a clean checkout of a pushed commit that the daemon builds in a session's working
directory before the session starts. A spawn without one runs in its directory as it stands. A spawn
with one holds a source, a git checkout on the daemon's host or a repository URL, and the daemon
pins it to a commit, materializes that commit into a new directory on the session's target, verifies
it, and only then starts the session there. No client ever lists a session over a partial checkout,
and the checkout never holds a credential.

For where the workspace lands, see [targets](./targets.md). For how the spawn picker finds what to
check out, see [sources](#sources). For how a forget or a prune removes a workspace, see
[workspace cleanup](./workspace-cleanup.md).

## Sources of a workspace

- **A path source** of a workspace spawn is a git checkout on the daemon's host. It resolves to its
  origin's URL, stripped of any credential, and to HEAD, which origin must already hold, so the
  session gets a commit anyone can fetch. Uncommitted and untracked changes stay behind: the daemon
  clones HEAD, leaves the checkout as it was, and warns with the count of paths it left. A spawn can
  refuse a dirty checkout instead. A dirty checkout whose HEAD origin lacks is refused, so the
  daemon never clones an older commit in its place. The picker's directory listing, under
  [Sources](#sources), also offers folders that are not checkouts.
- **A git source** is a repository URL with a branch or tag, a commit, or both. With both, the
  daemon checks out the commit, on the named branch when the upstream has it, and records the ref
  without checking that it still points at the commit. A source can name a daemon environment
  variable that holds a token. git receives the token through a private askpass helper for the ref
  lookup and the clone alone, and atc never writes, logs or stores it.

The daemon fetches only over the transports the config allows, https and ssh by default, and every
git command it runs carries the same list as git's own protocol allow-list, so an `insteadOf`
rewrite, an origin or a submodule cannot reach another transport either. The config refuses `ext::`
and `fd::` outright, since they run commands.

## Materializing

The working directory must be absolute, and must not exist on the target: the daemon creates it, so
it never fills or removes a directory someone else made. It works on the physical path the directory
resolves to, with every symlink resolved, and never removes anything through the path as written.

```mermaid
stateDiagram-v2
    [*] --> resolving
    resolving --> cloning
    cloning --> transferring
    transferring --> verifying
    verifying --> ready
    resolving --> failed
    cloning --> failed
    transferring --> failed
    verifying --> failed
```

The daemon records each phase in the store before the phase starts:

1. **Resolving** pins the source to a URL and a commit, readies the host, and creates the directory.
2. **Cloning** makes the clone and sanitizes it before it leaves its host: it strips everything that
   could authenticate as that host or run code for it, such as credential settings, hooks and the
   reflogs that record the clone URL, then checks that the history still reads. A commit with
   submodules or Git LFS paths is refused, because neither comes across clean.
3. **Transferring** unpacks the clone into the directory, for a clone built on the daemon's host.
4. **Verifying** checks on the target that HEAD is the pinned commit and every tracked file matches
   it.
5. **Ready** starts the session in the directory.

An imp clones a git source over its own network, so no repository bytes cross the daemon's link. It
makes a blobless clone of the pinned commit, ignoring the imp's own git config, and impd's broker
adds a GitHub credential to the clone's requests when the session's grants hold one. The daemon
builds the clone on its own host and uploads it instead for a path source, for a target other than
an imp, for a source with a token variable, whose token stays on the daemon's host, and once more
after a clone inside the imp fails. The image holds no git identity, so the daemon writes the daemon
host's git name and email into the checkout.

An execution provider can define `cloneSource`, to name a copy of the repository that is closer to
the host, such as a mirror on the same machine. The daemon asks only where it clones on the target:
the provider sets `cloneOnTarget`, the source is git, and the source has no credential. It asks
inside the `resolve-ref` step and gives the provider a limited time to answer, which
[read-clone-source.ts](../../../packages/daemon/src/workspace/read-clone-source.ts) sets. The
request and answer shapes live in [the design](../../design/clone-source.md). When the answer passes
its checks, the daemon skips the ref lookup and clones from the answer's URL. The imp provider
defines `cloneSource` only for a target that sets `cloneMirror`, and asks the mirror service on that
target's socket, as [the targets guide](../../guides/configuration/targets.md#clone-mirror)
describes. The checks hold when:

- the answer's commit is a full commit ID, equal to the ref when the ref is one and else to the
  pinned commit when there is one;
- its branch is null for a ref that is a commit ID, and else null or a valid branch name with no
  `refs/` prefix;
- its URL is a `git://`, `http://` or `https://` URL of the form `scheme://host/path`, with no user
  name, password, query, fragment, backslash or whitespace, because git and the URL parser read
  those differently.

The clone from a source is the blobless clone above, with two differences. It adds the URL's scheme
to the protocols git may use for that one clone, and it sets `origin` to the repository's own URL
once it has cloned, so no remote and no config value keeps the source's URL. The clone checks out
`<commit>^{commit}` and fails unless HEAD is that commit, because a branch named like a commit ID
would win over the commit otherwise. The daemon's own clone checks out the commit the same way. The
daemon times the clone from a source as its own `clone-source` step.

The daemon logs each failure below with the session ID and the reason, with user names, passwords,
queries and fragments stripped from any URL in it. Each one falls back, except a clone that holds
submodules or LFS files, which fails the spawn:

- A provider that answers with no source, throws, answers too late or fails a check sends the spawn
  down the path above, from the ref lookup on.
- A clone from the source that fails for any other reason than submodules or LFS files empties the
  directory and clones the answer's commit from the repository's own URL in the `guest-clone` step,
  with no ref lookup. The upload follows when that clone fails, with the same commit and no ref
  lookup. When the host cannot empty the directory, the daemon logs it and the upload follows, with
  no second clone.
- A clone from the source that holds submodules or LFS files fails the spawn, as any other clone
  does.

A git command whose output stays open after git exits, because a helper it started still holds it,
fails its step with `git_output_open` after a bounded wait. Each git command leads its own process
group, so the kill reaches those helpers.

The session's fleet row holds the URL without its credential, the commit and the ref, and the names
of the variables the session withholds: the token variable and the askpass context. The harness
starts without them on every provider, and so does each revive and headless run of the session.

## Claims and rollback

On a shared host, a workspace spawn that names its directory claims it against every session listed
there and every other workspace spawn in flight there, in the same step that checks it, so two
concurrent spawns never both take nested directories. Once the host is ready, the daemon checks the
claim again with each directory as the host resolves it, symlinks included. A directory the daemon
picked is claimed only at that second check, once per attempt, so two concurrent spawns of one
repository never refuse each other a directory that neither holds yet, and one of them takes it. A
refused spawn's `workspace_overlap` holds the session or spawn it overlaps. Plain spawns, those
without a workspace, share directories freely with each other and with listed sessions, but no plain
spawn may start inside a directory that a failed workspace spawn is removing.

A failure takes back what the spawn made. It destroys a host the session owned, and on a host that
stays, the parent's or the daemon's own machine, it removes only the directory its materialization
created. The removal enters the directory, checks where it landed, and removes the contents from
inside, and it runs only while no other session's or claim's directory lies inside. Otherwise the
directory stays, the daemon logs it, and the refusal holds it, so a retry into the same directory
fails as `workspace_exists` rather than writing over it. A failure whose outcome the daemon cannot
confirm keeps its claim until a daemon restart, since its directory may still hold what it left.

On a shared host, the daemon checks each listed session's directory as the host resolves it, and a
directory the host cannot resolve keeps the rollback's directory, since it may lie inside through a
symlink. One exception covers a relative directory that the host can no longer enter, such as one
removed inside the guest. The daemon joins it to the host's home and resolves that path through its
nearest existing directory, and every missing part of it lies beneath that directory, so the entry
keeps the rollback's directory only when the result lies inside. A relative directory stays
unresolved in two cases:

- It has a parent step, which the host follows through symlinks rather than lexically.
- A missing part of it is a symlink, such as one whose target was removed, which could lead
  anywhere.

An absolute directory the host cannot resolve stays unresolved, and so does every relative one when
the host cannot resolve its home.

A daemon that stops partway leaves a row short of ready. The next daemon fails every such row as
`workspace_interrupted` before it serves a request, and the directory stays on the target.

## Sources

A source is where the spawn picker finds what a session runs in: directories on the daemon's host, a
GitHub account's repositories, or a typed git URL. The daemon offers one source per entry of the
config's `sources` map, in the map's order and under the entry's id, and leaves out one its host
cannot run, such as GitHub without the `gh` CLI, with a line at startup. Every source request runs
on the daemon's host and checks the target the spawn will use, as a spawn does. The picker needs a
source to list anything, so a daemon that offers none gets a refusal in place of a list.

The picker shows every source in one list. It sends `sources.list` for every source at once and
keeps each source's listing on its own, so a slow or failed source never holds up another.

The daemon refuses a git listing that names no target that takes a workspace, and a git source lists
before the user picks a target. So the picker names one listing target and lists every git source
under it: the default target when that target takes a workspace, else the first target that takes
one. The listing cache keys each listing by that target. When no target takes a workspace, the
picker lists no git source. The target step opens after the pick in two cases:

- for a repository, when more than one target takes a workspace;
- for a directory, when more than one target can run it.

The picker branches on a source's kind, `path` or `git`, and never on its id.

On Enter, the picker asks the sources to read typed text, and the first reading other than `none`
wins. A path, such as `~/code` or `/srv/app.git`, goes to the path source first and then to the git
sources, since the git URL source reads any absolute path as a repository. Other text goes to the
git sources in the `sources` map's order, then to the selected row, then to the path source.

- **Directories** list the spawn history on the targets the caller may use, then the directories
  under the configured roots, then zoxide's list, and drop any that no longer exist. They complete a
  typed path on the daemon's host and resolve it the same way: `~` reads as the home of the user the
  daemon runs as, and a relative path reads from the directory the TUI runs in when the daemon runs
  on the TUI's machine, else from that home. The TUI reads every path through them, so it reads no
  path on its own host, and it asks for a completion once typing pauses, or at once on a tab. An
  adopt opens only on them.
- **GitHub** lists repositories through `gh`, as the account `gh` is signed in to sees them, at the
  clone URL form `gh` prefers. A typed `acme/`, or the entry's `owner`, names one account or
  organization, and the source lists that account's repositories through `gh repo list`. Without
  one, the source lists every repository the signed-in account can access, its own and those it
  reaches as a collaborator or an organization member, through the REST API's `user/repos`, the most
  recently pushed first. Either listing holds at most 500 repositories. The source reads
  `user/repos` one page of 100 at a time, up to five pages, and never through `gh api --paginate`,
  which reads every page, with no limit, before it prints any.
- **A git URL** lists nothing and reads what the owner types.

Every source reads a repository on the daemon's host, with that host's own git authentication and
the source's token when it names one, so every repository a picker offers is read with the same
credentials. Before a spawn, the picker probes a git source: one ref listing on the daemon's host,
resolving the ref the way a spawn does. A clone on an imp authenticates through impd's broker
instead, as [Materializing](#materializing) says. A caller that spawns with both the resolved commit
and its ref gets the commit it showed, whatever lands on the branch in between. A refused probe
holds the repository's other URL forms that a source knows, such as the ssh form of an https URL.

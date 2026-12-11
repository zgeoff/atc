# Workspaces

The user can start a session in an existing working directory or ask the daemon to build a Git
checkout on its execution target. Before starting the agent in a new checkout, the daemon claims a
fresh directory on the target and checks the commit and Git status there. The daemon records the
checkout separately from the session, so a checkout can be ready even when the agent fails to start.
Cleanup uses that record to find the checkout and checks the directory again before removing it.

```mermaid
flowchart LR
    request["Session spawn"] --> existing["Existing working directory"]
    request --> source["Source and destination"]
    source --> create["Claim directory and build checkout"]
    create --> verify["Verify checkout on target"]
    verify --> ready["Ready materialization record"]
    ready --> start["Start session"]
    existing --> start
    ready --> cleanup["Check checkout for cleanup"]
```

An execution target is where the daemon runs the agent and the Git commands that inspect its
workspace. A materialization record tracks the daemon's attempt to build a checkout for a session
and gives later cleanup the directory and starting commit to check.

[Execution targets](./targets.md) covers how the daemon checks target identity and capabilities.
[Session recovery](../sessions/recovery.md) covers which sessions the daemon restores.

## Sources and destinations

Source discovery gives the client a path or a repository to submit. Keep discovery and `git.probe`
advisory because the daemon still has to resolve and fetch the source for the clone. To pin a branch
tip, send the full branch ref and its commit.

Use a plain `cwd` to name a directory on the target. A workspace source requires a target that can
run commands and accept a transfer, even when it can clone directly. To clone from a path, the
daemon reads `HEAD` from the work tree on its own machine and clones that commit from origin. That
clone needs a readable Git tree, a usable origin and evidence that origin has the commit. A
remote-tracking branch can supply that evidence, but the clone still has to fetch the commit.
Uncommitted and untracked paths stay at the source. The daemon warns about changes Git reports or
refuses the spawn when the request asks it to. On a `local-pty` target, the daemon can use a path in
place if Git reports it is outside a repository and the normalized source and `cwd` match. The
daemon refuses in-place runs after other Git errors.

The daemon refuses workspace sources from callers using a session grant, since materialization reads
files and credentials on the daemon's machine. The daemon applies its Git transport policy to source
fetches and rejects credentials in expanded URLs from `git` workspace requests. Before reading a
`credentialRef`, it checks that the config allows the variable for the repository's HTTP or HTTPS
host. [Request authority](../access/request-authority.md) covers how caller grants reach the daemon.

Keep a caller-supplied workspace destination absolute and free of dot segments and control
characters so the claim and cleanup refer to the same path. When a Git request omits `cwd`, the
daemon chooses a destination under the configured workspace root, preferring the target's override.
The remote host resolves a home-relative root against its own home. The daemon can try a numbered
sibling when its own choice collides. It refuses a collision at an explicit destination, including a
dangling symlink. A session claim coordinates with spawns and removals in flight. Creating the
directory on the target establishes that this attempt owns the directory it fills.

## Checkout and verification

The daemon can clone on a capable target for a Git source without a `credentialRef`. A provider can
propose an alternate clone URL and commit. The daemon checks the answer against the requested pin
and keeps the repository URL as origin, so later Git operations refer to the repository the user
selected. Once the daemon accepts a commit, a fallback to the original repository or to an upload
must keep that commit even if the ref moves. The daemon stages the clone on its own machine for path
sources that need a clone and requests with a `credentialRef`. The daemon sanitizes the clone before
transferring it with its Git metadata, so the agent gets a repository without inheriting the clone's
credential setup.

Both clone paths refuse commits with submodules or Git LFS paths because the resulting checkout
would omit content. Both must pass the same verification on the target. The daemon clears Git
environment settings that could point the check at a different repository, then checks that `HEAD`
matches the pinned commit and Git status reports no tracked changes. It leaves untracked files out
of the launch check.

## Materialization records

The daemon starts the materialization record before staging and marks it `ready` only after the
target passes verification. The daemon keys the record by session ID and stores the destination it
chose when an automatic destination moves to a numbered sibling. Read a materialized checkout's
provenance in the listed session's `SessionWorkspace`. Recovery joins the stored session to its
ready materialization, so provenance survives a restart without cloning again. Treat the starting
commit as provenance even after the agent makes new commits.

The daemon filters the source credential variable, `GIT_ASKPASS` and `ATC_GIT_ASKPASS_SECRET` from
the inherited daemon environment. It records variable names so a revived session can apply the same
exclusions. If clone trust is requested, the daemon requires a verified clone and a supported target
and adapter before giving that checkout to the trust setup.
[Agent integration](../sessions/agent-integration.md) covers that setup.

If materialization fails, the daemon tries to remove the directory it marked as claimed and reports
any removal failure. The daemon can remove a ready checkout when it rolls back a spawn. At startup
the daemon marks unfinished materializations `failed` with `workspace_interrupted`. Keep that
reconciliation separate from session recovery and deletion. An unfinished record cannot establish
that the daemon owns a verified checkout.

## Removal

When automatic cleanup is enabled and session removal leaves the host in place, checkout removal
needs a ready record with an absolute path and starting commit, a usable session target binding, and
evidence that the session has stopped using the directory. Stopping the message bridge is part of
that evidence. If the session started a headless process, stopping the turn or receiving its result
gives insufficient evidence of process exit. When forgetting the session destroys its host, the
daemon skips the separate checkout check.

Keep checkout identity separate from the check for work. At cleanup the daemon requires a Git root
at the recorded directory, rejects a symlink there and checks that the repository contains the
starting commit. Requiring that commit at `HEAD` would keep a checkout solely because the user
advanced the branch. Under the default `unpushed` policy, the daemon checks more than Git status,
counting stashes, paths hidden from status, local commits outside remote-tracking refs, linked
worktrees and submodules. The daemon checks local Git evidence and skips untracked ignored files.
The `none` policy permits removal despite findings of work after a successful check. Foreign and
unchecked directories stay under either policy.

The daemon holds the recorded path while it checks for destructive cleanup. Keep the removal hold
through deletion. Before deleting, the daemon checks other sessions and in-flight directory claims
on the relevant host, including paths that reach the checkout through symlinks. It keeps the
directory if it cannot rule out another session's directory inside it, and checks on the host that
the directory still resolves to the path it intends to remove.

`atc workspaces prune` reports what it would remove by default. With `--yes` it can remove eligible
orphaned checkouts on targets without host lifecycle capabilities. It takes candidates from ready
records and skips directories used by the live or stored fleet or recorded for a spawning session.
Prune has the recorded target name and checks whether it can run there. Forget can check the
session's stored target identity as well. A workspace root scan can report an unrecorded or
unfinished directory as skipped. Keep the ready record as the source of candidates. Finding a
directory under the workspace root gives the daemon no authority to delete it.

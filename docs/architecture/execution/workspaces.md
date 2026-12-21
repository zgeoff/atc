# Workspaces

You can start a session in an existing working directory or ask the daemon to build a Git checkout
on the session's execution target. Before starting the agent in a new checkout, the daemon claims a
fresh directory on the target and checks the commit and Git status there. The daemon marks the
checkout `ready` before starting the agent and keeps the record even if it removes the checkout
during rollback. The daemon uses the record to find and recheck the checkout during cleanup.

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
workspace. The daemon tracks each attempt to build a session checkout in a materialization record.
During cleanup, the daemon checks the directory and starting commit in that record.

Read how the daemon checks target identity and capabilities in [Execution targets](./targets.md).
Read which sessions the daemon restores in [Session recovery](../sessions/recovery.md).

## Sources and destinations

The client can use source discovery to find a path or repository to submit. Keep discovery and
`git.probe` advisory because the daemon still has to resolve and fetch the source for the clone. To
pin a branch tip, send the full branch ref and its commit.

Use a plain `cwd` to name a directory on the target. For a workspace source, choose a target that
can run commands and accept a transfer, even if the target can clone directly. To clone from a path,
the daemon reads `HEAD` from the work tree on its own machine and clones that commit from origin.
The daemon needs a readable Git tree, a usable origin and evidence that origin has the commit. The
daemon can use a remote-tracking branch as evidence and still has to fetch the commit. The daemon
leaves uncommitted and untracked paths at the source. If Git reports changes, the daemon warns you
or refuses to start the session if you requested a clean source.

On a `local-pty` target, the daemon can use a path in place if Git reports it is outside a
repository and the normalized source and `cwd` match. The daemon refuses in-place runs after other
Git errors.

The daemon refuses workspace sources from callers using a session grant, since materialization reads
files and credentials on the daemon's machine. The daemon applies its Git transport policy to source
fetches and rejects credentials in URLs from `git` workspace requests after Git applies its
`url.<base>.insteadOf` rewrites. When Git cannot expand a URL, for example because a config file is
malformed, the daemon refuses the source with `invalid_git_url` and never checks the URL unexpanded.
Before reading a `credentialRef`, the daemon checks that the config allows the variable for the
repository's HTTP or HTTPS host. Read how caller grants reach the daemon in
[Request authority](../access/request-authority.md).

Keep a caller-supplied workspace destination absolute and free of dot segments and control
characters so the claim and cleanup refer to the same path. When a Git request omits `cwd`, the
daemon chooses a destination under the configured workspace root, using the target's override when
configured. The remote host resolves a home-relative root against its own home. The daemon can try a
numbered sibling if its chosen path is taken. If you supply a path that exists, the daemon refuses
to use it. This includes paths to dangling symlinks. The daemon uses a session claim to coordinate
with other sessions starting or being removed. The daemon establishes ownership for this attempt by
creating the directory on the target.

## Checkout and verification

The daemon can clone on a capable target for a Git source without a `credentialRef`. A provider can
propose an alternate clone URL and commit. The daemon checks the answer against the requested pin
and keeps the repository URL as origin, so later Git operations refer to the repository the user
selected. Once the daemon accepts a commit, keep it pinned when falling back to the original
repository or to an upload, even if the ref moves. The daemon stages the clone on its own machine
for path sources that need a clone and requests with a `credentialRef`. The daemon sanitizes the
clone before transferring it with its Git metadata, so the agent gets a repository without
inheriting the clone's credential setup.

The daemon rejects commits with submodules or Git LFS paths because either way of cloning would omit
content. Run the same verification on the target for both ways of cloning. The daemon clears Git
environment settings that could point the check at a different repository, then checks that `HEAD`
matches the pinned commit and Git status reports no tracked changes. The daemon ignores untracked
files in the launch check.

## Materialization records

The daemon starts the materialization record before staging and marks it `ready` only after the
target passes verification. The daemon keys the record by session ID. When it picks a numbered
sibling, it records the path it chose. Read a materialized checkout's provenance in the listed
session's `SessionWorkspace`. During recovery, the daemon joins the stored session to its ready
materialization record, so you can still read the checkout's provenance after a restart without
cloning again. Treat the starting commit as provenance even after the agent makes new commits.

The daemon filters the source credential variable, `GIT_ASKPASS` and `ATC_GIT_ASKPASS_SECRET` from
the inherited daemon environment. It records variable names so a revived session can apply the same
exclusions. If you request clone trust, the daemon requires a verified clone and a supported target
and adapter before it passes the checkout to the trust setup. Read how the daemon sets up trust in
[Agent integration](../sessions/agent-integration.md).

If materialization fails, the daemon tries to remove the directory it marked as claimed and reports
any removal failure. The daemon can remove a ready checkout when it rolls back a spawn. At startup
the daemon marks unfinished materializations `failed` with `workspace_interrupted`. Keep that
reconciliation separate from session recovery and deletion. The daemon cannot use an unfinished
record as proof that it owns a verified checkout.

## Removal

When you enable automatic cleanup and session removal leaves the host in place, the daemon needs a
ready record with an absolute path and starting commit, a usable session target binding, and
evidence that the session has stopped using the directory. The daemon has to stop the message bridge
as part of that check. If the session started a headless process, the daemon needs more evidence of
exit than a stopped turn or a turn result. When forgetting the session destroys its host, the daemon
skips the separate checkout check.

Keep checkout identity separate from the check for work. At cleanup the daemon requires a Git root
at the recorded directory, rejects a symlink there and checks that the repository contains the
starting commit. Allow that commit anywhere in the repository so a new commit at `HEAD` doesn't
prevent cleanup on its own. Under the default `unpushed` policy, the daemon checks Git status as
well as stashes, paths hidden from status, local commits outside remote-tracking refs, linked
worktrees and submodules. The daemon checks local Git evidence and skips untracked ignored files.
Under the `none` policy, the daemon can remove a checkout after a successful check even if it finds
work there. Under either policy, the daemon keeps foreign and unchecked directories.

Hold the recorded path from the start of the cleanup check through deletion. Before deleting, the
daemon checks other sessions and in-flight directory claims on the relevant host, including paths
that reach the checkout through symlinks. It keeps the directory if it cannot rule out another
session's directory inside it, and checks on the host that the directory still resolves to the path
it intends to remove.

`atc workspaces prune` reports what it would remove by default. With `--yes` it can remove eligible
orphaned checkouts on targets without host lifecycle capabilities. It takes candidates from ready
records and skips directories used by the live or stored fleet or recorded for a spawning session.
When pruning, the daemon checks whether it can run on the target named in the record. When
forgetting a session, the daemon can also check the session's stored target identity. When scanning
a workspace root, the daemon can report directories with no record or an unfinished record as
skipped. Use ready records to select candidates because finding a directory under the workspace root
alone doesn't authorize deletion.

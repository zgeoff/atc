# Sources and workspaces

To work in an existing worktree, choose it in the picker and select a local target. To make a fresh
checkout on your target, choose a repository. In the daemon's `~/.config/atc/config.json`, set what
appears in the picker and where atc puts fresh checkouts. If atc will destroy the host when you
forget a session, save any work you need from that host before you confirm.

## Sources

1. If you use `dirs.roots`, `workspaces.githubOwner`, or `workspaces.sources`, migrate them before
   you add a `sources` map. Use the preview and write steps in
   [Migrating from the old keys](./agents.md#migrating-from-the-old-keys). If you already have a
   `sources` map, move the old values into it by hand and remove the old keys.
2. Set `sources` on the daemon. This example lists projects and their worktrees, adds a GitHub
   source for one organization, and keeps the option to type a Git URL.

   ```json
   {
     "sources": {
       "dirs": { "roots": ["~/projects", "~/projects/*/.worktrees/*"] },
       "github": {},
       "acme": { "kind": "github", "owner": "acme-tools" },
       "git": {}
     }
   }
   ```

   A plain root lists its visible child directories. A glob lists the directories it matches. Name
   hidden folders such as `.worktrees` in the pattern. Add `~/wt/*/*` for worktrees stored under
   `~/wt/<project>/<branch>`. Use one pattern per depth because atc rejects `**`.

3. [Restart the daemon](../using-atc.md#restarting-the-daemon) and open the spawn picker with `n`.
   Pick a worktree from the directory rows and use a local target to work in place. To make a fresh
   checkout, choose a repository. If a worktree is missing, check that the pattern matches its path
   on the daemon's machine. If a source is missing, check the daemon's startup log. For GitHub,
   check that the daemon can find `gh` and that its account can see the repository.

To clone a repository by URL, use HTTPS or SSH with the default settings. If you need to clone a
repository on the daemon's machine by `file://` URL, add `file` to `workspaces.gitTransports` and
restart the daemon. This gives clients that can request a clone access to Git repositories the
daemon can read. Leave `http` out when you need encryption. See
[Sources and destinations](../../architecture/execution/workspaces.md#sources-and-destinations).

## Git credentials

1. Put a token with read access to the private repository in the environment that starts the daemon.
   List the variable and the repository host in the daemon's config.

   ```json
   {
     "workspaces": {
       "gitCredentials": { "ATC_GIT_CLONE_TOKEN": { "hosts": ["git.example.com:8443"] } }
     }
   }
   ```

2. Restart the daemon and pass the variable name in the Git workspace of your `atc_session_spawn`
   request.

   ```json
   {
     "workspace": {
       "kind": "git",
       "url": "https://git.example.com:8443/orchard/inventory.git",
       "ref": "refs/heads/main",
       "credentialRef": { "kind": "env", "name": "ATC_GIT_CLONE_TOKEN" }
     }
   }
   ```

   The daemon uses the token for the clone and keeps it out of the session. If the daemon refuses
   the reference, check the variable name and the exact URL host, including any non-default port. If
   the token is missing, check the daemon's launch environment.

## Choose where checkouts go

1. Under `workspaces` in the daemon's config, set a shared root and any overrides by target ID.

   ```json
   {
     "workspaces": { "root": "~/workspaces", "targets": { "cloud": "/srv/work" } }
   }
   ```

   Use an absolute path or a path starting with `~/`. The target resolves a home-relative root
   against its own home directory.

2. Restart the daemon and pick a repository and target. Accept the proposed destination to use that
   target's override or the shared root. In an `atc_session_spawn` request with a Git workspace,
   omit `cwd` to let atc choose the path.
3. To choose the path yourself, enter an unused absolute path on the target. If atc reports that the
   path already exists, choose another path. After launch, check the session's working directory for
   the path atc used.

## Cleanup when you forget a session

1. Before you confirm a forget, check whether atc will destroy the session's host. If it will, push
   your commits and copy out any other files you need, including work from other sessions on that
   host. atc destroys the host without checking its checkouts for unpushed work, even with
   `workspaces.cleanup.enabled` set to `false`.
2. If the host will stay and you want to keep the checkout and session state folder, set
   `workspaces.cleanup.enabled` to `false` and restart the daemon before you forget the session.
   With the default cleanup settings, atc checks its checkout for local work before removing it.
3. Select the session, press `X`, and confirm. If atc keeps a checkout after checking it, read the
   reason in the session list or the daemon log. See
   [Workspace removal](../../architecture/execution/workspaces.md#removal) for the checks and the
   reasons a folder can stay.

## Removing leftover folders

1. Preview cleanup for unused state folders and checkouts on targets such as `local`, where
   forgetting a session leaves the host in place.

   ```bash
   atc workspaces prune
   ```

   Read the verdicts and the total before you remove anything.

   ```text
   remove  orchard-main-12  412 MB  clean
   keep    till-main-3       43 MB  1 uncommitted or untracked path
   skip    notes                   no atc record
   state   2 folders        1.9 GB  no listed session
   run again with --yes to remove 1 workspace and 2 state folders (2.3 GB)
   ```

2. Save the work you need from any checkout you plan to remove. If atc reports local work in a
   checkout you want to clear, commit and push the work you want to keep, then preview again. Prune
   uses `workspaces.cleanup.check` even when automatic cleanup is disabled. If you set it to
   `"none"`, a checkout can qualify for removal while it still holds local work.
3. When you are ready to delete the eligible checkouts and state folders, run prune with `--yes`.
   atc checks again and reports each checkout it removed.

   ```bash
   atc workspaces prune --yes
   ```

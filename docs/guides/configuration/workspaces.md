# Sources and workspaces

To work in an existing worktree, choose it in the picker and select a local target. To make a fresh
checkout on your target, choose a repository. Set the picker sources and checkout paths in the
daemon's `~/.config/atc/config.json`. If atc will destroy the host when you forget a session, save
any work you need from that host before you confirm.

## Sources

1. If you use `dirs.roots`, `workspaces.githubOwner`, or `workspaces.sources`, migrate them before
   you add a `sources` map. Use the preview and write steps in
   [Migrating from the old keys](./agents.md#migrating-from-the-old-keys). If you already have a
   `sources` map, move the old values into it by hand and remove the old keys.
2. Set `sources` on the daemon. To list projects and their worktrees, add a GitHub source for one
   organization, and keep the option to type a Git URL, use this example.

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

   Use a plain root to list its visible child directories. Use a glob to list the directories that
   match the pattern. Name hidden folders such as `.worktrees` in the pattern. Add `~/wt/*/*` for
   worktrees stored under `~/wt/<project>/<branch>`. Use one pattern per depth because atc rejects
   `**`.

3. [Restart the daemon](../using-atc.md#restarting-the-daemon) and open the spawn picker with `n`.
   Pick a worktree from the directory rows and use a local target to work in place. To make a fresh
   checkout, choose a repository. If a worktree is missing, check that the pattern matches its path
   on the daemon's machine. If a source is missing, check the daemon's startup log. For GitHub,
   check that the daemon can find `gh` and that its account can see the repository.

To clone a repository by URL, use HTTPS or SSH with the default settings. If you need to clone a
repository on the daemon's machine by `file://` URL, add `file` to `workspaces.gitTransports` and
restart the daemon. Clients that can request a clone can then access Git repositories the daemon
can read. Leave `http` out when you need encryption. See
[Sources and destinations](../../architecture/execution/workspaces.md#sources-and-destinations).

## Git credentials

1. To use a read token for an HTTPS clone, set it in the daemon's launch environment. List the
   variable name and host under `workspaces.gitCredentials`.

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

   The daemon clones with the token, transfers the checkout to the target, and keeps the token out
   of the session. Match the URL's hostname and any non-default port. atc rejects port `80` in
   `hosts`. If the token is missing, check the daemon's launch environment.

## Choose where checkouts go

1. Set `workspaces.root` to change the default `~/.local/share/atc/workspaces`. Set
   `workspaces.targets` to override the root by target ID.

   ```json
   {
     "workspaces": { "root": "~/workspaces", "targets": { "cloud": "/srv/work" } }
   }
   ```

   Use an absolute path or start the path with `~/` to use the target's home directory.

2. Restart the daemon if you changed the config. Pick a repository and target. Accept the proposed
   path. atc uses the target override, shared root, or default root, in that order. Omit `cwd` in an
   `atc_session_spawn` Git workspace request to use the same roots.
3. To choose the path yourself, enter an unused absolute path on the target. If atc reports that the
   path exists, choose another path. After launch, check the session's working directory for
   the path atc used.

## Cleanup when you forget a session

1. Before you confirm that you want to forget a session, check whether atc will destroy its host.
   If atc will destroy the host, push your commits and copy out any other files you need, including
   work from other sessions on that host. atc destroys the host without checking its checkouts for
   unpushed work, even with `workspaces.cleanup.enabled` set to `false`.
2. If the host will stay and you want to keep the checkout and session state folder, set
   `workspaces.cleanup.enabled` to `false` and restart the daemon before you forget the session.
   With the default cleanup settings, atc checks the session's checkout for local work before
   removing the checkout.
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
   checkout you want to remove, commit and push the work you want to keep, then preview again. atc
   applies `workspaces.cleanup.check` when you run prune, even if you disabled automatic cleanup.
   If you set the check to `"none"`, atc can remove a checkout that still holds local work.
3. When you are ready to delete the eligible checkouts and state folders, run prune with `--yes`.
   atc checks again and reports each checkout it removed.

   ```bash
   atc workspaces prune --yes
   ```

# Releasing atc

Merge the release pull request to ship the atc and atc-gateway binaries and both npm packages.
Verify the release before you announce it. If a release is incomplete,
[recover it](#recover-a-release) from the run for the release commit or ship the next version.

## Set up release access

1. Create or reuse a GitHub App with webhooks disabled. Give it read and write access to Contents
   and Pull requests, then install it on `zgeoff/atc`.
2. Set the repository Actions variable `RELEASE_APP_ID` to the App's client ID. Save its private key
   in the Actions secret `RELEASE_APP_PRIVATE_KEY`. release-please uses the App to update the pull
   request and trigger its checks without manual approval.
3. Install the App on `zgeoff/homebrew-tap`. Then set the repository Actions variable `HOMEBREW_TAP`
   to `homebrew-tap` so the release workflow can update `Formula/atc.rb` for stable releases.
4. Add a GitHub Actions trusted publisher in the npm settings for each of `@atcx/contract` and
   `@atcx/client`. Set the repository to `zgeoff/atc`, the workflow to `main.yml` and the
   environment to `release`. Allow direct publishing with `npm publish`. For a new package, publish
   its first version by hand so npm has a package to configure.
5. Check the
   [npm trust prerequisites](https://docs.npmjs.com/cli/v11/commands/npm-trust/#prerequisites), then
   run `npm trust list <package>` for each package. Expect repository `zgeoff/atc`, workflow
   `main.yml` and environment `release`.

## Cut a release

1. If you need an exact version, put `Release-As: <version>` in the footer of a commit on `main`.
   For a squash merge, put the footer in the squash commit body. Check that the release pull request
   proposes the requested version.
2. Open the release pull request from `release-please--branches--main`. Check the version and
   changelog, then wait for the checks on its latest commit to pass.
3. Squash-merge the pull request by hand. Wait for the Main run on the merge commit to finish before
   merging more changes. If another push arrives while the run is waiting, GitHub can replace the
   run and leave the release without artifacts from the merge commit.
4. Check the [GitHub release](https://github.com/zgeoff/atc/releases) tagged `@zgeoff/atc@<version>`
   for the binaries and `SHA256SUMS`. For a stable release, check that Homebrew and both npm
   packages list the new version.

## Cut a prerelease

1. Follow the
   [prerelease setup](https://github.com/zgeoff/tools/blob/main/docs/architecture/prereleases.md)
   for the root component in `release-please-config.json`. Check that the release pull request
   proposes the candidate version.
2. [Merge and verify the release](#cut-a-release). Check that GitHub marks it as a prerelease. For
   each npm package, run `npm view <package> dist-tags`. Check that `next` points to the candidate
   and `latest` still points to a stable version. With the default install script or Homebrew, you
   get a stable release.
3. To ship the stable version, follow the
   [final release procedure](https://github.com/zgeoff/tools/blob/main/docs/architecture/prereleases.md#ship-the-final-version).
   Check that the release pull request proposes the version without a prerelease suffix.

## Recover a release

### Start missing pull request checks

1. Check the release App settings. If GitHub shows **Approve workflows to run**, approve the run.
2. If GitHub queues no checks after you fix the App settings, close and reopen the release pull
   request to trigger them. Wait for the checks on its latest commit before merging.

### Recover a missing tag

1. Open the Main run for the release pull request's merge commit. If the release job failed, check
   its log and fix any release App settings that caused the failure.
2. Rerun the failed jobs. Check that GitHub has the tag and release. If the tag exists and the
   release is incomplete,
   [recover the missing files, formula or package](#recover-missing-release-files-a-formula-or-an-npm-package).

If a later push replaced the waiting run, check the next Main run for the tag. That run can tag the
release. Match the run's artifacts to the commit it built.

### Recover missing release files, a formula or an npm package

1. Find the Main run for the tagged commit. If the run failed, fix any setup problem you can without
   changing the tagged commit. Rerun the failed jobs from that run. The jobs reuse the run's
   artifacts. They skip matching files on GitHub and versions published to npm.
2. If no run built the tagged commit, or if you need to change the code or workflows, ship the next
   version. Verify its release files and packages. While a stable release is missing its files, pin
   a working version with the install script.

## Install a release to check it

1. On macOS or Linux (arm64 or x64), install the latest stable release. With Homebrew, run
   `brew install zgeoff/tap/atc`. Otherwise, run the install script.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/zgeoff/atc/main/install.sh | sh
   ```

   The script installs to `~/.local/bin` after checking `SHA256SUMS`. If you are logged in to GitHub
   with `gh`, the script also checks build provenance before it installs.

2. To check a candidate or use an earlier release, set `ATC_INSTALL_VERSION` on the `sh` command.
   Set `ATC_INSTALL_DIR` if you want to keep your current binary in place.

   ```sh
   curl -fsSL https://raw.githubusercontent.com/zgeoff/atc/main/install.sh |
     ATC_INSTALL_VERSION=9.4.0-rc.1 ATC_INSTALL_DIR=./release-check sh
   ```

   Replace the example version with a published version. Run `./release-check/atc --version` and
   check that atc reports that version.

3. To start a local session, put your chosen agent's `claude`, `codex` or `grok` command on the
   daemon's `PATH`, or [configure pi](../guides/configuration/agents.md#run-pi-headlessly). atc runs
   pi without a separate pi CLI. Export the environment variables you need before starting the
   daemon because the release binary skips `.env` files.

If you installed the old npm CLI with `bun add -g @zgeoff/atc`, remove it with
`bun remove -g @zgeoff/atc` before installing a release binary.

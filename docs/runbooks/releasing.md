# Releasing

A release happens when someone merges the release PR by hand. release-please keeps one release PR
open on `main`, and each releasable commit that lands updates its version bump and changelog. The PR
releases two packages, each with its own version, changelog and tag:

| Package                | Tag                      | Changelog                       | Commits it counts                  |
| ---------------------- | ------------------------ | ------------------------------- | ---------------------------------- |
| atc, the root package  | `@zgeoff/atc@<version>`  | `CHANGELOG.md`                  | every commit                       |
| the gateway federation | `@atc/gateway@<version>` | `packages/gateway/CHANGELOG.md` | each commit to `packages/gateway/` |

Only the atc release ships files. The gateway binary ships with it, since it builds from the same
commit, and reports the gateway's version. The `release` job in `main.yml` calls the shared
release-please workflow of `zgeoff/tools` at the repo's sync tag, with its merge input off, so no
workflow merges that PR. The run of the merge tags the release. Once the checks and the binaries job
pass, its `release-assets` job calls the shared release-assets workflow of `zgeoff/tools`, which
attaches the compiled binaries that this run built and tested, with their `SHA256SUMS`, to the
release whose `@zgeoff/atc@` tag points at the run's commit. Its `homebrew-formula` job then pushes
the Homebrew formula of that release's version, and its `publish` job sends `@atcx/contract` and
`@atcx/client` to npm, from tarballs that the binaries job packed with no credential. No job builds
either again, so a release ships the bytes the tests passed. When merges land together, one run can
test a newer commit than the one the release tags. That run publishes the npm packages but attaches
no binaries, so you recover the binaries as [Recovering a release](#recovering-a-release) says. The
[release-assets doc](https://github.com/zgeoff/tools/blob/main/docs/architecture/release-assets.md)
in zgeoff/tools says how the shared workflow checks the files and which release gets them. The rest
of this page covers what the automation does not: the one-time setup, how to cut a release, and how
to recover a failed one.

## One-time setup

### The release App

A pull request that `GITHUB_TOKEN` creates or pushes to starts no workflow, so a release PR it
opened would get no CI. The workflow therefore uses a GitHub App token.

1. Create a GitHub App, or reuse `zgeoff-release`, with any homepage URL and the webhook off.
2. Give it read and write access to Contents and to Pull requests, then install it on `zgeoff/atc`.
3. Generate a private key, and add it to the repo settings:
   - the Actions variable `RELEASE_APP_ID`, set to the App's client ID, which the variable keeps
     under its old name
   - the Actions secret `RELEASE_APP_PRIVATE_KEY`, set to the `.pem` contents
4. In the repo's Actions settings, allow GitHub Actions to create and approve pull requests.

Without the App, the release PR still opens, but no CI runs on it.

### The Homebrew tap

The formula lives in a second repository, `<owner>/homebrew-tap`, under `Formula/atc.rb`.

1. Create the `homebrew-tap` repository, and install the release App on it.
2. Add the Actions variable `HOMEBREW_TAP`, set to `homebrew-tap`, the repository name alone.

Install the App on the tap before you set the variable: with the variable set and the App missing
there, the `homebrew-formula` job fails when it mints the tap token. With the variable unset, that
job leaves the formula alone and runs every other step.

### The npm trusted publisher

The `publish` job of `main.yml` publishes `@atcx/contract` and `@atcx/client` through npm's trusted
publishing, so no npm token exists. npm takes the job's GitHub identity in place of one, and records
where the package was built.

For each of `@atcx/contract` and `@atcx/client`:

1. On npmjs.com, open the package's settings.
2. Add a trusted publisher of type GitHub Actions, with the repository `zgeoff/atc`, the workflow
   file `main.yml` and the environment `release`.
3. Run `npm trust list <package>`. Expect one entry for `zgeoff/atc` and `main.yml`.

Without the entry on `@atcx/client`, the publish of the client fails after the contract's goes out.
For a new package, publish it by hand once before you follow these steps, because npm sets a trusted
publisher only on a package that exists.

## Cutting a release

1. Open the release PR, the one release-please opened from the `release-please--branches--main`
   branch, and wait for its checks to pass.
2. Squash-merge it. The merge starts the release run on `main`.

## Recovering a release

- **The release PR has no checks.** `RELEASE_APP_ID` is unset, so the release job skipped the App
  token step, and release-please opened the PR with `GITHUB_TOKEN`, which starts no workflow. Set up
  the App, then close and reopen the PR to start its checks.
- **The release job fails before release-please runs, and its error holds a release PR and the
  workflow files changed since its merge.** The release App's token has no Workflows permission, so
  GitHub refuses it a tag on a merge commit that a change to `.github/workflows/` has left behind
  the head of `main`. The job fails on every later run until you recover:
  1. On the merged release PR, replace the label `autorelease: pending` with `autorelease: tagged`.
     release-please then skips that version.
  2. Merge a commit with the footer `Release-As: <next patch version>`.
  3. Merge no pull request that changes `.github/workflows/` until the new release PR has merged and
     its run has tagged it.
- **The release is tagged, but its binaries, formula or npm package are missing.** Re-run the failed
  jobs of the run that tagged it: that run holds the binaries and tarballs it built, so the release
  ships the bytes its tests passed. A re-run of the `release` job itself sees the tag and tags
  nothing, and the jobs after it then ship. The re-run attaches only the binaries the release lacks
  and replaces none, so you can re-run safely. A re-run of a failed job uses the workflow file of
  the original commit, so it cannot help when the failure is deterministic: fix it, then merge a
  commit.
- **The release is tagged, but the run that tested its commit attached no binaries.** This happens
  when merges land together and a later run tags the release, since the `release-assets` job
  attaches only to the release whose tag points at its run's commit, and warns. Recover with a
  dispatch on `main`:
  1. Check that no commit on `main` since the tag changed the binaries, because the dispatch
     attaches the binaries that `main`'s head builds.
  2. Start the run, with the release's tag:

     ```bash
     gh workflow run main.yml --ref main -f tag=@zgeoff/atc@<version>
     ```

     Expect: the run's `release-assets` job attaches each binary the release lacks, then
     `SHA256SUMS`.

  The dispatch runs no other release job, so it leaves the Homebrew formula and the latest mark
  alone. The next release's run updates the formula. When a release upload fails half way, follow
  the recovery in the
  [release-assets doc](https://github.com/zgeoff/tools/blob/main/docs/architecture/release-assets.md#when-an-upload-fails-half-way).

- **A release needs a specific version.** Put `Release-As: <version>` in the footer of a commit that
  lands on `main`. A squash merge takes the footer from the squash body, so pass it there:

  ```bash
  gh pr merge <pr_number> --squash --body 'Release-As: <version>'
  ```

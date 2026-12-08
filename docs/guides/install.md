# Installing atc

atc ships as a prebuilt binary for macOS and Linux, on arm64 and x64. It needs at least one of the
`claude`, `grok` or `codex` CLIs on your `PATH`. Once it is installed, run `atc`, as
[using atc](./using-atc.md) describes.

## Homebrew

```bash
brew install zgeoff/tap/atc
```

## The install script

```bash
curl -fsSL https://raw.githubusercontent.com/zgeoff/atc/main/install.sh | sh
```

The script puts the latest `atc` in `~/.local/bin`. It checks the binary against the release's
`SHA256SUMS`, and against its build provenance when the `gh` CLI is logged in, and installs nothing
when a check fails. Three variables change it:

- `ATC_INSTALL_VERSION` installs a release such as `9.3.0` instead of the latest.
- `ATC_INSTALL_DIR` installs somewhere other than `~/.local/bin`.
- `ATC_RELEASES_URL` points at another releases page, which defaults to the
  [atc releases](https://github.com/zgeoff/atc/releases).

## From npm

The `@zgeoff/atc` npm package is deprecated and gets no new releases. If you installed atc with
`bun add -g @zgeoff/atc`, remove it with `bun remove -g @zgeoff/atc` and install a binary instead.

## Environment

atc takes its environment from the process that starts it: a shell, a systemd unit or an MCP client
entry. A release binary never reads a `.env` file, so a line in `~/.env` reaches neither the daemon
nor the sessions it starts. Start the daemon from an environment that exports what your agents need,
since every local session inherits the daemon's environment.

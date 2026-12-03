#!/usr/bin/env bash
# Installs the pinned Claude Code and Codex builds, then runs the checks that need them: the
# embedded mod's drift, the mod's tests, and the Codex bridge's tests. CI runs this through
# `ci:bridges`; run it by hand to test the bridges against the same builds.
# The mods API is early access and changes between Claude Code releases, and the Codex App Server
# API is experimental and changes between Codex releases, so each bridge is tested against one
# exact build. The Codex test reports a different installed one.
set -euo pipefail

cd "$(dirname "$0")/.."

export CLAUDE_CODE_VERSION=2.1.294
export CODEX_VERSION=0.163.0

npm install --global "@anthropic-ai/claude-code@$CLAUDE_CODE_VERSION" "@openai/codex@$CODEX_VERSION"

bun run check:atc-bridge-drift
bun run test:atc-bridge
bun run test:codex

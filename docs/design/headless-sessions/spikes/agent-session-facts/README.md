# Spike: agent session facts

This spike checks the facts that the headless sessions design, the durable agent kind design and
boxxy's agent worker design take on trust about the Claude Agent SDK, pi-durable and the impz
broker. It ran each check against the installed package's types and source, the current docs, or a
local fake provider, with no credential and no call to a model provider. Read it before you build a
part of one of those designs.

## Question

Do the SDK's result fields, tool options, abort and resume behave as the designs assume; does
pi-durable keep one writer per store, recover on open, copy with `VACUUM INTO` and open read-only;
can pi-ai use a subscription token through an impz placeholder; and can an impz GitHub App grant be
narrowed to one repo's git and API paths?

## Answer

- The SDK's result carries every field the designs name, but `modelUsage` and `total_cost_usd` on a
  resumed query include every earlier query of the session, an aborted one included. Each turn's
  usage is the difference from the previous turn's totals.
- An aborted query yields no result and is resumable. An error result is followed by a throw. A
  schema that declares draft 2020-12 makes the CLI exit before any result.
- pi-durable recovers a killed run on open, and a `VACUUM INTO` copy opens and runs. It never locks:
  a second process that opens a live store takes over the first one's running tool as interrupted.
- pi-ai sends a token as OAuth only when it contains `sk-ant-oat`, so impz's placeholder goes out as
  an API key.
- A grant's path filter can hold one repo's git and REST paths, but `gh` reaches pull requests and
  issues through `/graphql`, which no repo filter covers.

Four assumptions break as written, in whole or in part: per-turn usage, one writer per store, the pi
credential, and a repo-scoped grant for `gh`. Each design still works with four changes: per-turn
usage by difference, a store lock in the runner, an OAuth-shaped placeholder for pi, and the owner's
decision on `/graphql`.

## Run it

```bash
./run-sdk-probes.sh <claude-agent-sdk-package-dir>
./run-pi-probes.sh <node_modules-with-pi-durable-1.8.0>
bun filter-probe.ts <copy-of-impz-is-request-in-filter.ts>
```

Find the versions, the sandbox and the other commands in the [setup](results.md#setup).

## Results

Read the [results](results.md) for each assumption, its evidence, its verdict and the change each
design should make.

## Untested

Every check that needs a live model or a live GitHub App is untested. Find each one in the
[untested list](results.md#untested).

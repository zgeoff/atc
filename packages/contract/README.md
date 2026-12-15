<div align="center">
  <h1>@atcx/contract</h1>

  <p>
    <a href="https://www.npmjs.com/package/@atcx/contract"><img src="https://img.shields.io/npm/v/@atcx/contract" alt="npm version"></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  </p>

  <p>
    <a href="../../docs/README.md">Documentation</a>
  </p>
</div>

**@atcx/contract** defines the oRPC contracts and schemas you use with the atc daemon, gateway, and
clone mirror service.

## Install

Use Node.js or Bun with ES modules.

```bash
npm install @atcx/contract
```

## Usage

Parse a daemon event with `DAEMON_EVENT_SCHEMA`.

```ts
import { DAEMON_EVENT_SCHEMA } from '@atcx/contract';

const event = DAEMON_EVENT_SCHEMA.parse({
  ev: 'SessionRenamed',
  sessionID: 's123',
  name: 'Inventory',
  namedBy: 'user',
});
```

See examples for the [daemon contract](../client/src/connection/start-connection.ts),
[fleet contract](../app/src/gateway/run-gateway.ts), [light imports](../client/src/connect.ts),
[schema helpers](../config/src/hooks/collect-hooks.ts), and
[clone mirror](../execution/imp/src/test-utils/start-stub-clone-mirror.ts).

## Features

- Check
  [daemon compatibility](../../docs/architecture/requests/api-compatibility.md#the-daemon-handshake)
  with `checkDaemon` and the `daemon.hello` response.
- Use the [fleet contract](../../docs/architecture/requests/daemon-routing.md) for typed `/rpc`
  calls and [`@atcx/client`](../client/README.md) to connect.
- Parse events and session records with `DAEMON_EVENT_SCHEMA` and `PUBLISHED_RECORD_SCHEMA`.
- Import session environment variable names, state paths, and error codes from
  `@atcx/contract/light` without loading the request schemas.
- Implement `cloneMirrorContract` on the
  [Unix socket for an imp target](../../docs/guides/configuration/targets.md#clone-mirror).

In `fetch`, resolve the request against an up-to-date copy of the repository. Use `ref` directly
when it is a commit ID. For any other `ref`, use the pinned `sha` if supplied, or resolve `ref` to a
commit. Return the full commit ID and a `git`, `http`, or `https` clone URL that the imp can reach.
Leave credentials, queries, and fragments out of the URL. Return the short branch name, or `null`
for a commit ID or a ref that resolves without a branch. If you cannot supply a clone source, return
`{ ok: false, reason }`. See
[Workspaces](../../docs/architecture/execution/workspaces.md#checkout-and-verification) for commit
pins and fallback.

## Configuration

Validate atc configuration with [`CONFIG_FILE_SCHEMA`](./src/config/config-file-schema.ts).

## Documentation

See the [atc documentation](../../docs/README.md).

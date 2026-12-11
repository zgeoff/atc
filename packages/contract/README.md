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

## Features

- **Daemon API.** Use `DAEMON_CONTRACT` for daemon requests. To check the major version and compare
  features, pass the `daemon.hello` response to `checkDaemon`. See
  [API compatibility](../../docs/architecture/requests/api-compatibility.md#the-daemon-handshake).
- **Gateway API.** Use `FLEET_CONTRACT` for the gateway's typed `/rpc` API. To open daemon or
  gateway connections, use [`@atcx/client`](../client/README.md).
- **Schemas.** Use `DAEMON_EVENT_SCHEMA` for events, `PUBLISHED_RECORD_SCHEMA` for session records,
  and [`CONFIG_FILE_SCHEMA`](./src/config/config-file-schema.ts) for atc configuration.
- **Lightweight imports.** Import session environment variable names, state paths, and error codes
  from `@atcx/contract/light` to avoid loading the request schemas.
- **Clone mirror.** Implement `cloneMirrorContract` from `@atcx/contract/clone-mirror` on the Unix
  socket you [configure for an imp target](../../docs/guides/configuration/targets.md#clone-mirror).
  The imp provider calls the mirror's oRPC `fetch` procedure.

In `fetch`, resolve the request against an up-to-date copy of the repository. Use `ref` directly
when it is a commit ID. For any other `ref`, use the pinned `sha` if supplied, or resolve `ref` to a
commit. Return the full commit ID and a `git`, `http`, or `https` clone URL that the imp can reach.
Leave credentials, queries, and fragments out of the URL. Return the short branch name, or `null`
for a commit ID or a ref that resolves without a branch. If you cannot supply a clone source, return
`{ ok: false, reason }`. See
[Workspaces](../../docs/architecture/execution/workspaces.md#checkout-and-verification) for commit
pins and fallback.

## Documentation

See the [atc documentation](../../docs/README.md).

<div align="center">
  <h1>@atcx/contract</h1>

  <p>
    <a href="https://www.npmjs.com/package/@atcx/contract"><img src="https://img.shields.io/npm/v/@atcx/contract" alt="npm version"></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  </p>

  <p>
    <a href="../../docs/architecture/protocol/contract.md">The published contract</a> •
    <a href="../../docs/architecture/protocol/protocol.md">The client protocol</a>
  </p>
</div>

**contract** holds the schemas and constants your program needs to talk to an atc daemon and read
what it writes.

atc hosts coding-agent sessions in a daemon, and this package holds the daemon's side of the
conversation: the oRPC request contract, the event and session record schemas, the hello answer, the
error codes, the session environment names, and the paths of the daemon's sockets and state. The
daemon and every atc client build on the same package, and each atc release publishes it at atc's
version. To start, resolve the daemon's socket with `resolveAtcPaths`, send `daemon.hello`, and pass
the answer to `checkDaemon` to learn whether the daemon speaks your version of the contract.

## Install

The package ships an ES module with its type declarations, for Node or Bun. It depends on Zod 4 and
oRPC's contract library.

```bash
bun add @atcx/contract
```

oRPC's declarations import `@opentelemetry/api`, which oRPC lists only as an optional peer. A
project that type-checks the declarations of its dependencies, with `skipLibCheck` off, installs it
beside the package:

```bash
bun add -d @opentelemetry/api
```

## Usage

Work out where the daemon's socket should be, then check that it speaks your version of the
contract. A daemon of another major version refuses the hello before you get an answer to check:

```ts
import { checkDaemon, resolveAtcPaths } from '@atcx/contract';

// the expected paths; the client also tries the socket the daemon recorded
const paths = resolveAtcPaths(process.env);
const check = checkDaemon(hello); // hello is the answer to `daemon.hello`
// { verdict: 'match' | 'older' | 'newer' | 'unreadable', ... }; 'match' adds missing and added
```

Parse what the daemon writes:

```ts
import { DAEMON_EVENT_SCHEMA } from '@atcx/contract';

const event = DAEMON_EVENT_SCHEMA.parse(raw);
```

## Features

- **The request contract.** `DAEMON_CONTRACT`, the oRPC contract of every daemon procedure, with
  each input and answer schema.
- **Events and records.** `DAEMON_EVENT_SCHEMA` for the event stream, and `PUBLISHED_RECORD_SCHEMA`
  for the session record a session's helpers read.
- **Checking a daemon.** `checkDaemon` compares the major version in the hello answer with the
  contract's, and lists the features that differ.
- **The gateway.** `GATEWAY_PATHS`, the routes atc-gateway serves grouped as browser, machine and
  probe paths, and `GATEWAY_REGISTRY_SCHEMA`, the rules of the gateway's registry file.
- **The light entry.** `@atcx/contract/light` holds the session environment names, the state paths
  and the error codes without the request contract, for a process that starts once per event.
- **The clone mirror.** `@atcx/contract/clone-mirror` holds `cloneMirrorContract`, the oRPC contract
  with one procedure, `fetch`, that a clone mirror service can implement and a client can call. No
  atc execution provider calls it yet. It takes `{ url, ref, sha? }` and answers
  `{ ok: true, url, sha, branch }` or `{ ok: false, reason }`, where `url` is the mirror's own clone
  URL and `branch` is `null` when the source sits on no branch. It imports only `@orpc/contract` and
  `zod`, nothing from the request contract. The
  [design](../../docs/design/clone-source.md#the-mirror-contract) gives the reasons.

## Configuration

`CONFIG_FILE_SCHEMA` parses the top-level keys of atc's `config.json`. See the
[configuration guide](../../docs/guides/configuration.md) for each key.

## Documentation

Read [the published contract](../../docs/architecture/protocol/contract.md) for what the package
holds and how its version moves with atc's.

# Use atc from TypeScript

Use [`@atcx/client`](../../packages/client/README.md) to connect to a daemon or gateway. Use
[`@atcx/contract`](../../packages/contract/README.md) to parse their data or implement a clone
mirror. Start atc before running the daemon examples.

## Client

To connect and stream events, follow the [client README](../../packages/client/README.md#usage).

### Find the socket and open it directly

Use `connect()` for automatic discovery. To call procedures by name, open a direct connection.

```ts
import { readDaemonSocketPaths } from '@atcx/client';
import { openDaemonConnection } from '@atcx/client/connection';
import { resolveAtcPaths } from '@atcx/contract/light';

const paths = resolveAtcPaths(process.env);
const socketPaths = await readDaemonSocketPaths(paths);
console.log(socketPaths);
const connection = await openDaemonConnection(
  { path: paths.daemonSocketPath },
  { client: 'inventory' },
);
try {
  const result = await connection.request('session.list', {});
  console.log(result);
} finally {
  await connection.close();
}
```

Find the types for the target, hello message, options and per-call context in the
[connection exports](../../packages/client/src/connection/index.ts).

### Handle a connection error

```ts
import { AtcError, connect } from '@atcx/client';
import type { ErrorCode } from '@atcx/client';

try {
  await using daemon = await connect();
  const result = await daemon.session.list({});
  console.log(result);
} catch (error) {
  if (!(error instanceof AtcError)) {
    throw error;
  }
  const code: ErrorCode = error.code;
  console.error(code, error.message, error.data);
}
```

See the [client types](../../packages/client/src/index.ts) and
[`GatewayOptions`](../../packages/client/src/gateway/connect-gateway.ts) for typed options, events
and daemon procedures.

## Contract

### Parse daemon data

```ts
import { readFile } from 'node:fs/promises';
import { connect } from '@atcx/client';
import { PUBLISHED_RECORD_SCHEMA, checkDaemon, toSessionID } from '@atcx/contract';
import { SESSION_ENV_NAMES } from '@atcx/contract/light';

const recordFile = process.env[SESSION_ENV_NAMES.sessionRecord];
if (recordFile !== undefined) {
  const contents = await readFile(recordFile, 'utf8');
  const record = PUBLISHED_RECORD_SCHEMA.parse(JSON.parse(contents));
  console.log(record);
}

await using daemon = await connect();
console.log(checkDaemon(daemon.hello));

const sessionID = process.env[SESSION_ENV_NAMES.sessionID];
if (sessionID !== undefined) {
  const result = await daemon.session.get({ session: toSessionID(sessionID) });
  console.log(result);
}
```

Use the same schema methods for [config](../../packages/contract/src/config/config-file-schema.ts),
[requests](../../packages/contract/src/daemon-contract/request-param-schemas.ts) and
[events](../../packages/contract/src/daemon-events/daemon-event.ts). See how atc wires the
[daemon contract](../../packages/client/src/connection/start-connection.ts) and
[fleet contract](../../packages/app/src/gateway/run-gateway.ts). Follow the
[contract definitions](../../packages/contract/src/fleet-contract/fleet-contract.ts) to build a
fleet contract. Find the other schemas, ID constructors, constants and types in the
[contract exports](../../packages/contract/src/index.ts).

### Resolve paths and read session variables

```ts
import {
  SESSION_ENV_NAMES,
  resolveAtcPaths,
  resolveHomeDir,
  resolveStateDir,
} from '@atcx/contract/light';

console.log(resolveAtcPaths(process.env).daemonSocketPath);
console.log(resolveStateDir(resolveHomeDir(process.env)));
console.log(process.env[SESSION_ENV_NAMES.sessionID]);
```

See the [light exports](../../packages/contract/src/light/index.ts) for protocol versions, header
names and error codes.

### Parse optional settings

To apply defaults to missing or invalid settings, use the optional schema helpers.

```ts
import {
  buildOptionalBoolean,
  buildOptionalNonEmptyString,
  buildOptionalString,
  buildOptionalStringArray,
} from '@atcx/contract/schema';

const animations = buildOptionalBoolean().parse(undefined) ?? true;
const profile = buildOptionalNonEmptyString().parse('') ?? 'inventory';
const prefix = buildOptionalString().parse(undefined) ?? '';
const labels = buildOptionalStringArray().parse(['build', null]) ?? [];
console.log({ animations, profile, prefix, labels });
```

### Implement a clone mirror

Follow the [clone mirror setup](./configuration/targets.md#clone-mirror) and use
[`cloneMirrorContract` in the example server](../../packages/execution/imp/src/test-utils/start-stub-clone-mirror.ts).
Use [the clone mirror types](../../packages/contract/src/clone-mirror/clone-mirror-contract.ts) for
the client and the `fetch` input and output.

<div align="center">
  <h1>@atcx/client</h1>

  <p>
    <a href="https://www.npmjs.com/package/@atcx/client"><img src="https://img.shields.io/npm/v/@atcx/client" alt="npm version"></a>
    <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
  </p>

  <p>
    <a href="../../docs/README.md">Documentation</a>
  </p>
</div>

**@atcx/client** is a typed client for an atc daemon or an atc-gateway fleet.

## Install

Use Node 22 or later, or Bun, with ES modules.

```bash
npm install @atcx/client
```

If you check dependency declarations with `skipLibCheck` disabled, install `@types/node`.

## Usage

[Start atc](../../docs/guides/using-atc.md) before connecting to the local daemon.

```ts
import { connect } from '@atcx/client';

await using daemon = await connect({ client: 'build-watcher' });
const list = await daemon.session.list({});
console.log(list.sessions);

for await (const event of daemon.events()) {
  console.log(event.ev);
}
```

Use the gateway's origin and a
[bearer token with read access](../../docs/guides/gateway.md#service-tokens).

```ts
import { connectGateway } from '@atcx/client/gateway';

const token = process.env['ATC_GATEWAY_TOKEN'];
if (!token) {
  throw new Error('Set ATC_GATEWAY_TOKEN before running this example.');
}

const fleet = connectGateway({ url: 'https://atc.example.com', token });
const list = await fleet.session.list({});
console.log(list);

for await (const item of await fleet.events.stream({})) {
  console.log(item);
}
```

Find examples of socket discovery, direct connections and error handling in the
[TypeScript guide](../../docs/guides/typescript.md#client).

## Features

- **[Daemon connections](../../docs/architecture/requests/api-compatibility.md):** If the connection
  drops, reconnect and check the `AtcError` details before resending a call.
- **[Gateway connections](../../docs/architecture/requests/daemon-routing.md):** Reuse the session
  IDs you get from the gateway in later fleet calls.
- **[Event delivery](../../docs/architecture/requests/event-delivery.md):** Read stored events with
  `events.read()` or follow new fleet events with `events.stream()`, which resumes after the last
  event ID when the client retries a dropped connection.
- **[Gateway tokens](../../docs/guides/gateway.md#service-tokens):** If you renew access tokens,
  pass a token callback so the client can get a fresh token for each request and whenever it
  reconnects a stream.

## Documentation

See the [atc documentation](../../docs/README.md).

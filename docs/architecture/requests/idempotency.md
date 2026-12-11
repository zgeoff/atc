# Request idempotency

To retry the same operation, give `session.spawn`, `session.message` or `session.submit` an
`idempotencyKey`. The gateway records which daemon to send the request to, and the daemon records
the effect. A retry can recover an answer once the daemon records completion. The gateway reports
`outcome_unknown` when a replay-only lookup finds no daemon claim.

```mermaid
flowchart LR
    Request[Keyed request] --> Binding[Gateway binding]
    Binding -->|Unsent permits first send| Ledger[Bound daemon's ledger]
    Binding -->|Marked sent means replay-only| Ledger
    Ledger -->|New claim| Effect[Session, message or turn]
    Effect -->|Durable evidence| Ledger
    Ledger -->|Existing claim| Outcome[Replayed answer or refusal]
```

The gateway stores the daemon's name and state identity for the key in a binding. The daemon
reserves an `effectRef` in its ledger claim before work starts, so it can look for the effect after
an interruption. With `replayOnly: true`, the daemon looks up an existing claim.

See [daemon routing](./daemon-routing.md) for how the gateway picks a daemon before binding a key,
and [request authority](../access/request-authority.md) for how the daemon decides which callers can
reach a session.

## Key and payload

Both stores scope a key to a caller and an operation. The gateway uses the request principal. The
daemon uses the owner namespace for unscoped local calls and the connection principal for scoped
connections that have one. When a call uses a principal and the connection has none, the daemon uses
the delegated principal. For calls from a remote session bridge, the daemon scopes the key to the
session that holds the grant. For keyed calls with a connector principal, the MCP server that
connects directly to a named daemon derives its key from the connector principal and supplied key,
so connectors sharing a connection principal can use the same supplied key independently.

Both stores refuse a held key with a different payload as `idempotency_conflict`. Preserve the hash
of each store's own input. The gateway hashes the forwarded arguments after resolving IDs, while the
daemon hashes parsed arguments with defaults applied. Both ignore object member order, the key and
`replayOnly`. The daemon also ignores the message's `from` field. If a retry changes the forwarded
arguments, the gateway can reject it even when the daemon's hash still matches.

## Gateway binding

Keep the binding in the gateway store across gateway restarts. Gateway instances that share the
store share the first binding. If you omit the daemon on retry, the gateway uses the held binding
even if the default changed. If you specify a different daemon on retry, the gateway returns
`idempotency_conflict`. When looking up a binding, the gateway returns `daemon_unavailable` if the
bound daemon is missing from the registry or its state identity differs.

A retry can make the first send while the binding is unsent. The gateway marks the binding sent
before writing to the connection. It then sends replay-only requests, including its single reconnect
attempt after a lost reply. If the connection fails, the gateway can withdraw the claim that created
an unsent binding. If the gateway crashes after marking the binding sent and before writing the
request, the binding can survive without a daemon claim. The daemon refuses that lookup with
`idempotency_key_unknown`, which the gateway reports as `outcome_unknown`. If the direct MCP
connection drops during a keyed request, the MCP server resends the same request after reconnecting,
so the daemon can run it if it never received the first send.

## Daemon claim and replay

Serialize work under the same caller, operation and key until the claim settles, so concurrent
requests cannot both start work under a held claim. Release the claim for a start error other than
`EffectRemainsError`. If start reports an `EffectRemainsError` or the daemon fails to make the
effect durable or record completion, keep the claim and answer `outcome_unknown` with the effect
reference, subject to access checks. These operations reject `replayOnly: true` without a key as
`bad_args`.

For a successful spawn, save the fleet before completing the claim, so the daemon can recover if it
stops between those writes. On startup, the daemon treats interrupted claims as uncertain and
completes them when it finds matching durable evidence. It looks for the session in the fleet, the
message in the inbox, or the turn by its effect reference. The daemon can record a turn before the
line reaches the terminal, so recovering a turn does not confirm delivery. Some terminal submits
produce no turn to recover after interruption.

On replay, the daemon prefers the listed session for a spawn and the current status for a message.
For a submit, it uses the stored answer or the recovered turn number. Keep launch checks inside the
work that starts a spawn, so the daemon can answer a replay even if the original parent is gone. If
a reconciled spawn has neither a listed session nor a stored answer, the daemon returns
`no_such_session` with the reference to the session it created.

Keep current access checks on replay. On a scoped spawn replay, the daemon checks access to the
recorded target identity and the session tree it finds. The gateway can remember an effect reference
from an earlier refusal, but `/rpc` drops that cached reference because the daemon has not checked
access to it for the current reply.

## Retention

The daemon sweeps completed claims after its advertised retention period and keeps uncertain claims.
The gateway counts routed answers and refusals other than `outcome_unknown` as completed outcomes.
It keeps completed bindings for twice the retention it learned from the daemon, measured from the
last completed outcome it recorded. When sweeping bindings, the gateway keeps pending and uncertain
bindings and bindings without a retention period. A completed binding can outlive the daemon's
answer, so a gateway retry can return `outcome_unknown` even after an earlier success. Once both
completed records expire, an ordinary request using the same key can start a new effect.

# Request idempotency

The user can give `session.spawn`, `session.message` or `session.submit` an `idempotencyKey` to
retry the same operation. The gateway remembers where it can send the request, and the daemon
records the effect. A retry can recover an answer once the daemon records completion. The gateway
reports `outcome_unknown` when a replay-only lookup finds no daemon claim.

```mermaid
flowchart LR
    Request[Keyed request] --> Binding[Gateway binding]
    Binding -->|First send| Ledger[Bound daemon's ledger]
    Binding -->|Later sends are replay-only| Ledger
    Ledger -->|New claim| Effect[Session, message or turn]
    Effect -->|Durable evidence| Ledger
    Ledger -->|Existing claim| Outcome[Replayed answer or refusal]
```

A binding records the daemon's name and state identity for the key. A daemon ledger claim reserves
an `effectRef` before work starts, so the daemon can look for the effect after an interruption. A
replay-only request (`replayOnly: true`) asks the daemon to consult an existing claim.

See [daemon routing](./daemon-routing.md) for how the gateway picks a daemon before binding a key,
and [request authority](../access/request-authority.md) for how the daemon decides which callers can
reach a session.

## Key and payload

Both stores scope a key to a caller and an operation. The gateway uses the request principal. The
daemon uses the owner namespace for unscoped local calls and the connection principal for scoped
connections that have one. A delegated principal supplies the namespace when the connection has
none. For a keyed call with a connector principal, the MCP server that connects directly to a named
daemon derives the sent key from the principal and the supplied key, so connectors sharing a
connection principal can use the same supplied key independently.

Both stores refuse a held key with a different payload as `idempotency_conflict`. Preserve the hash
of each store's own input. The gateway hashes the forwarded arguments after resolving IDs, while the
daemon hashes parsed arguments with defaults applied. Both ignore object member order, the key and
`replayOnly`. The daemon also ignores the message's `from` field. A retry can therefore pass the
daemon's comparison and still conflict at the gateway if it changes forwarded arguments.

## Gateway binding

Keep the binding in the gateway store across gateway restarts. Gateway instances that share the
store share the first binding. At the binding check, a retry that omits the daemon uses the held
binding even if the default changed. At the binding check, the gateway refuses a conflicting
explicit daemon with `idempotency_conflict`. At binding lookup, the gateway returns
`daemon_unavailable` if the bound daemon is missing from the registry or its state identity differs.

Record the first send before writing the request to the connection. A binding left unsent can still
grant a first send, and a gateway connection failure can withdraw the claim that created an unsent
binding. Once marked sent, the binding makes later sends replay-only, including the gateway's single
reconnect attempt after a lost reply. A crash between marking the send and writing the request can
therefore leave a binding with no daemon claim. The daemon refuses that lookup with
`idempotency_key_unknown`, which the gateway reports as `outcome_unknown`. If the direct MCP
connection drops during a keyed request and reconnects, it resends the same request, so the daemon
can run it if it never received the first send.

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

Replay can reflect the effect's current state. A spawn prefers the listed session and a message
prefers its current status. A submit uses its stored answer or the recovered turn number. Keep
launch checks inside the work that starts a spawn, so a replay can answer even if its old parent is
gone. If a reconciled spawn has neither a listed session nor a stored answer, the daemon returns
`no_such_session` with the reference to the session it created.

Keep current access checks on replay. On a scoped spawn replay, the daemon checks access to the
recorded target identity and the session tree it finds. The gateway can remember an effect reference
from an earlier refusal, but `/rpc` drops that cached reference because the daemon has not checked
access to it for the current reply.

## Retention

The daemon sweeps completed claims after its advertised retention period and keeps uncertain claims.
The gateway counts routed answers and refusals other than `outcome_unknown` as completed outcomes.
It keeps completed bindings for twice the retention it learned from the daemon, measured from the
last completed outcome it recorded. The sweep leaves pending and uncertain bindings and bindings
without a retention period. A completed binding can outlive the daemon's answer, so a gateway retry
can return `outcome_unknown` even after an earlier success. Once both completed records expire, an
ordinary request using the same key can start a new effect.

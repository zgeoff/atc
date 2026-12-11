# The imp provider

The `imp` provider runs each top-level session in an imp of its own, a VM that impd hosts, and each
sub-session on the same target in its parent's imp. An imp can sleep with its processes inside and
wake later from memory, so a kill of a top-level session puts its imp to sleep rather than ending
the session, and a revive finds the agent exactly as it was, unless the imp cold-booted in between.
The provider declares every capability. It runs a headless turn's process through impd's exec
channel with no terminal. When the session takes its credential from the broker, the process starts
only once the host's binding admits it, and impd requires the broker for it, as for a terminal
harness.

The daemon reaches impd only through an imp port, an interface the tests drive with a fixture port
that runs real pseudo-terminals. The fixture port builds every answer and refusal in the shape that
impd's published client types give it, then passes it through the translations the real port uses. A
change to impd's contract that the fixture no longer matches therefore fails the type check, and
bumping the pinned client reruns that check.

For the checks every provider shares, see [Targets](./targets.md). For the broker grants an imp can
hold, see [runtime auth](./runtime-auth.md).

## Holding an imp

A sub-session joins its parent's imp only when its resolved target matches the parent's binding in
both name and identity; any other sub-session gets an imp of its own. Inside the parent's imp, a
sub-session is one more process: its spawn wakes the imp when the parent left it asleep, and a kill
of the sub-session ends its own harness alone and never asks impd to sleep the imp. When that
harness was the imp's last, impd sleeps the idle imp on its own, as the next paragraph says.

The daemon holds an imp with a lease labelled with its daemon id. It renews the lease while a
harness runs there and gives it back when the imp's last harness ends, so impd sleeps an idle imp on
its own. A kill gives the lease back first, then asks impd to sleep the imp without force. When
another owner's lease keeps the imp awake, the daemon takes its own lease back and the kill fails
with `host_leased`, so a kill never pulls an imp out from under someone else. A confirmed forget
destroys the imp, which ends every lease on it.

A start that fails while it readies the imp takes back only what it did. It destroys an imp it
created, since no session holds it, and on an imp that existed before, it gives back the lease it
took and leaves the imp.

Each harness is an impd session named after its atc session, and the daemon is its one attacher.
When the daemon stops, it closes its connections and gives its leases back but leaves every harness
running, so an idle imp goes to sleep with its sessions inside. The next daemon's revive wakes the
imp from memory and attaches to each harness again. A daemon that crashes cannot give its leases
back, so each one lapses when its length runs out, and the next daemon takes its leases under the
same label, since the label holds the daemon id the store keeps.

## The host identity

The provider reports each imp's name, impd's id for it, and impd's identity issuer, which the daemon
puts in the session's `host`
([the host a session runs on](../daemon/sessions.md#the-host-a-session-runs-on)). The name is the
imp's name, built from the host key. The id comes from impd's answer, never from the name: a new imp
made under the same name gets a new id.

- Every readying reads the imp from impd, and keeps the id of the imp it found or created. A
  readying that finds no imp drops the kept id before it creates one.
- A restore's check of an existing host keeps the id it reads, and drops the kept id when impd holds
  no imp.
- A destroy drops the kept id.

A session whose imp the daemon has not readied or checked since it started lists its imp's name and
no id. The issuer is a fact of impd, read from its status report with the version check. The
provider keeps the issuer each readying and restore check reads. While impd's identity is off, the
report holds no issuer and the session lists none.

## The guest folder

Each session's files live in the target's guest folder inside the imp. The provider places that
folder inside the scratch folder that impd declares in its system report, unless the target sets its
own. A Claude Code session there reports through an atc inside the imp, which the daemon readies
before the session starts:

- When the target points at the image's own atc and that atc prints the daemon's version, the daemon
  links to it and uploads nothing. It runs the image's atc for its version once per binary, because
  a cold start of that atc takes most of a readying. The same command that links it prints the
  binary's resolved path, inode, size and modification time, and a new imp whose binary matches
  takes the known version without running it.
- Otherwise a compiled daemon on Linux copies its own binary into the guest folder.
- A daemon run from source has no binary to copy, so it refuses a remote Claude Code spawn whose
  image holds no matching atc, and its refusal holds both versions.

A cold boot of the imp clears the guest folder, so each readying restores the link or the copy. The
session's settings and its copy of the `atc-bridge` mod unpack into a folder for the session. Its
[record](./session-record.md) goes to impd's read-only files, which refuse a plain write from any
process in the imp. On an impd or an imp agent from before them, the record lands in the guest
folder instead, owned by root and mode 0444. A remote session's statusline prints only the owner's
own command, as a local one does.

## Working directories

A relative working directory inside an imp lies under the home of the user that the harness or
command runs as, which is where the daemon's claims on directories place it. impd itself starts a
process in a relative directory from the root, where its agent runs. The provider therefore starts
such a process at the root as a shell that enters the directory from the home through every symlink
on the way, then runs the process in its place. A harness and a command in one relative directory
land in one physical directory, and a directory missing under the home fails the start.

## The session bridge

A session inside an imp never reaches the daemon's sockets. Each harness gets a socket of its own
inside the imp, which impd forwards to the daemon, and the daemon serves it as the session bridge, a
closed dialect of its own. A headless turn's process gets the same socket from its start until it
ends. Through the bridge, the session's hooks report, its notes and answers land, its tap takes
messages, and its statusline report lands:

| Operation     | Does                                                            |
| ------------- | --------------------------------------------------------------- |
| a hook line   | a hook report for this session, as the reporter socket takes it |
| `note`        | a note or an answer, landing once under the id it carries       |
| `tap.open`    | makes this connection the session's message tap                 |
| `tap.ack`     | marks a message delivered                                       |
| `status.read` | the session's own state                                         |

Every operation acts on the session the bridge serves, so no line holds a session id, and no
operation changes the session's record. The bridge answers an unknown operation, a malformed line or
a hook line for another session with `forbidden`, and closes the connection. A hook report that
holds an agent session id which a session on another host holds, live or only in the fleet, leaves
the session's own id in place, so a conversation never moves to another host's session.

The daemon reads the first line of each connection to pick its dialect. It hands a connection whose
first line is a session store's hello, such as a pi host's, to that store, which checks the turn and
token the hello carries ([the storage server](../agents/pi.md#the-storage-server)). The daemon
closes a store's connection once the guest has written its last line. A client-protocol message
opens a client connection for a session whose spawn granted it atc access, and the daemon serves
that connection with the session's access alone
([principals](../protocol/principals.md#a-sessions-atc-access)). For any other session, the daemon
closes such a connection unanswered. Every other first line opens the bridge.

Each harness start or attach binds its bridge to the session, its target and identity, its host and
a new epoch. Before each bridge line, the daemon checks that binding against the live session, and
fails the line closed with `stale_binding` once the session is gone, has moved, or has started or
attached again, so an old harness can never report as a new one. On a store's connection, the store
checks the turn and token instead. The binding holds no secret: reaching the socket inside the imp
is the proof. One imp is one trust domain, so a sub-session in its parent's imp can reach the
parent's socket too. The per-session socket and binding stop accidental crossings between sessions,
never a hostile process inside the same imp.

Every hook report and note opens a connection of its own, so the bridge closes each connection once
the guest has written its last line and the bridge has answered the lines before it. impd keeps a
relayed connection open until both ends have finished, and caps how many one forward holds open. A
bridge that waited for the guest alone would fill that cap within one long turn, and impd would then
close each new connection unread: hooks would be lost, and notes would wait in the outbox.

A Claude session's start report is the one exception. Claude Code leaves the atc-bridge mod off when
the mod misses its load limit at launch, and starts the first turn only after the start report's
hook ends. The bridge therefore keeps that connection open until the session's tap attaches, which
shows that the mod loaded, or until the daemon has written the session's copy of the mod again,
which makes Claude Code load it before the first turn
([when the mod is left off](../agents/agent-integration.md#when-the-mod-is-left-off)).

## Reconnecting

A connection to a harness that ends without an exit reconnects without waking the imp, and the
session lists as `reattaching` until it does. Where the session carries output offsets, the daemon
resumes after the last byte it holds, at the generation it last saw, and drops any byte below that
offset, since impd may repeat bytes across connections. A resume that finds a gap, an offset impd
refuses, or a session without offsets gets a fresh attach instead: the daemon clears the screen and
takes impd's replay.

A connection whose network path goes silent ends as well, so a frozen screen never waits for a
keystroke. The daemon pings impd on each session socket and each tunnel socket, and ends a socket
that hears nothing within a few missed pings. impd's own ping timeout closes only impd's side of
such a socket, and a resize sent into it never reaches the process. Every reattach carries the
viewer's current size, and impd sizes the running process's terminal to it.

The first reconnects follow a short list of delays. When impd stays unreachable past those, the
daemon keeps trying at a steady delay until a window has passed since the first failed reconnect,
and the session stays `reattaching` meanwhile. A restart of impd, such as an upgrade, puts its imps
to sleep and outlasts the short delays. The harness ends as `ended` when the window ends. A
reconnect that succeeds starts a new window. An `INVALID_RESUME` refusal gets a fresh attach at
once, as above. Any other refusal from impd, a bad answer or an authorization failure ends the
harness at once, with no retry. The provider's `reconnectDelaysMs`, `steadyReconnectDelayMs` and
`reattachWindowMs` options set the delays and the window, and their defaults are in
[create-imp-provider.ts](../../../packages/execution/imp/src/create-imp-provider.ts).

impd's answer to the reconnect decides how the harness ended:

- A sleeping imp leaves the session asleep, for a revive to find.
- A process impd no longer holds in the same boot ended with the exit code impd kept for its
  generation.
- A process lost to a cold boot ended with the cause of the first boot after the daemon's own, such
  as a watchdog reboot, or with the cause unknown when impd no longer remembers the daemon's boot.

The session bridge's socket comes back on a reconnect of its own. impd ends the reverse forward
behind it for good when the forward's tunnel socket closes, while the harness runs on. The provider
therefore listens on the same socket again while the imp is awake, until the harness ends. A hook
that runs in the gap finds no socket and is lost, while a note waits in the outbox beside the socket
for the next connection. A forward that the imp's sleep ended stays ended, because a listen wakes a
sleeping imp; the harness that a wake revives opens a forward of its own.

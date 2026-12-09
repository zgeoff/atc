# docker-target

A config can give the daemon an execution target of the `docker` provider, so each session runs in
Docker containers on the daemon's host. The agent's sign-in stays in a volume, out of every
container's environment.

## Sub-features

- Containers: each session gets a harness container, which runs the agent, and a `-relay` sidecar
  that carries its hooks to the daemon. The two share a `-relay` volume.
- Volumes: the session's own volume, its `-relay` volume, and one sign-in volume that every session
  shares.
- Token: the agent reads its token from a file in the sign-in volume. No container's environment
  holds it.
- Kill and wake: a kill pauses the session's containers, and a revive runs it again.
- Forget: removes the session's containers and volumes, and keeps the sign-in volume.

## How a user reaches it

- A `docker` entry under `targets` in the config, picked at spawn, from the TUI or with
  `atc_session_spawn`.

## How to drive it

Switch to the `docker` target as the conventions say; its `up` compiles atc and builds an image with
a stand-in claude. Then:

```wringer
bun verify action spawn-docker-session --name wv-docker
bun verify action inspect-docker-session
bun verify action wake-docker-session --name wv-docker
bun verify db query "select name, exited, target from fleet where name = 'wv-docker'"
bun verify action forget-docker-session --name wv-docker
bun verify action inspect-docker-session
```

`inspect-docker-session` lists the run's containers and volumes, and says whether a container's
environment holds the token and whether the stand-in read it from the file.

## Gotchas

- The run's daemon calls its one docker target `box`, which the `fleet` table shows.
- `inspect-docker-session` reads only the run's objects, whose names start `atcverify`, and leaves
  out the short-lived `run-` containers in which the daemon runs a command on a session's host.
- `down` removes every container, volume and image of the run.

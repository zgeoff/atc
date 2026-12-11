# Run Claude on a Docker target

Use a compiled atc release on a Linux machine with a local Docker Engine of the same architecture.
Run the Docker commands on the daemon's machine against the socket you configure for the target.
Before you start a session, prepare the image and store a Claude token in the target's sign-in
volume. See [Execution targets](../../architecture/execution/targets.md) for how atc binds sessions
to targets.

1. Pull or build your image on the daemon's Docker Engine. Use a Linux image with glibc that matches
   the daemon's architecture. Include `sh`, `tar`, `git`, and the Claude CLI on `PATH`. Set the
   image's user to one with a home directory. Check that Docker can find the tag you'll put in the
   config.

2. Add the target to the daemon's [config file](../configuration.md). Merge the example into your
   config and replace the image tag with yours. Keep your existing targets.

   ```json
   {
     "targets": {
       "local": { "provider": "local-pty" },
       "box": { "provider": "docker", "image": "ghcr.io/example/agents:1.4.0" }
     }
   }
   ```

   Keep the `local` target to run local sessions. If Docker uses a socket other than
   `/var/run/docker.sock`, set `socket` to its absolute path.

3. Create the sign-in volume and get a token. In Bash, set the image and socket to match your config.
   For the volume name, use the value of `signInVolume` if you set one. Otherwise, append `sign-in`
   to `namePrefix`, which defaults to `atc-`.

   ```bash
   image=ghcr.io/example/agents:1.4.0
   socket=/var/run/docker.sock
   volume=atc-sign-in
   docker --host "unix://$socket" volume create "$volume"
   docker --host "unix://$socket" run --rm -it --entrypoint claude "$image" setup-token
   ```

   Follow the sign-in link and copy the token Claude shows you.

4. The following command replaces any token in the volume. Run it in the same shell. When prompted,
   paste the token and press Enter. The terminal hides what you paste.

   ```bash
   (
     read -rs -p 'Claude token: ' atc_claude_token && test -n "$atc_claude_token" &&
       printf '%s' "$atc_claude_token" |
       docker --host "unix://$socket" run --rm -i --user root --entrypoint sh \
         --volume "$volume:/sign-in" "$image" \
         -c 'umask 022 && cat > /sign-in/claude-oauth-token'
   )
   ```

   The command saves `claude-oauth-token` in the volume for the image's user to read.

5. Restart the daemon to load the target. [Spawn a session](../using-atc.md#spawning-a-session)
   with Claude, choose a repository, and select `box` when asked for the target. Check that Claude
   answers a prompt.

   If atc reports a missing sign-in, check that you wrote the token to the configured volume on
   the right Engine and that the image's user can read it. If Claude rejects the token, repeat
   steps 3 and 4, then start a fresh session.

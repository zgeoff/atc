# Run Claude on a Docker target

Use a compiled atc release on a Linux machine with a local Docker Engine of the same architecture.
Run the Docker commands on the daemon's machine against the socket you configure for the target.
Before you start a session, prepare the image and store a Claude token in the target's sign-in
volume. See [Execution targets](../../architecture/execution/targets.md) for how atc binds sessions
to targets.

1. Pull or build your image on the daemon's Docker Engine. Use a Linux image with glibc that matches
   the daemon's architecture. Include `sh`, `tar`, `git`, and the Claude CLI on `PATH`. Set the
   image to run as a user with a home directory. Check that Docker can find the image by the tag
   you'll use in the config.

2. Merge the example into `~/.config/atc/config.json` on the daemon host. Keep your existing
   targets and use your image tag.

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

3. Create the sign-in volume and get a token. In Bash, set the image and socket to match your
   config. If you set `signInVolume`, use its value as the volume name. Otherwise, append `sign-in`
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

5. [Restart the daemon](../using-atc.md#restarting-the-daemon) to load the target. When you
   [spawn a session](../using-atc.md#spawning-a-session), choose Claude, a repository and the `box`
   target. Send Claude a prompt and check for a reply.

   If atc reports a missing sign-in, check that you saved the token in the configured volume on the
   Docker Engine for the target's socket. Check that the image's user can read the token. If Claude
   rejects the token, repeat steps 3 and 4, then start a fresh session.

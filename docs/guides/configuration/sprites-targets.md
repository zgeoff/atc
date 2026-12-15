# Run Claude on Sprites

Use a `sprites` target to run Claude on Fly.io Sprites. Give the daemon a Sprites token for the
organization that owns the connector. Keep your Anthropic API key in that connector so Sprites can
add it to Claude's requests outside the VM. See
[runtime credentials](../../architecture/access/runtime-credentials.md#broker-authority) for how atc
checks connector access.

## Set up the target and test it

1. In the Fly.io dashboard, select your organization and add a
   [Sprites connector for Anthropic](https://fly.io/sprites/ecosystem/#use-sprites-with-anthropic).
   Save your Anthropic API key in the connector and copy the connector ID.

2. Turn off **Allow all sprites** in the connector's access settings. Set the name prefix to the
   `spritePrefix` you plan to use in atc, such as `atc-`. Use the name prefix as the only access
   rule so any sprite with a matching name can use the connector. Give each Sprites target a
   distinct prefix that does not start with another Sprites target's prefix.

3. In the same organization, open **Sprites**, then **Tokens**, and create an API token. Set
   `SPRITES_TOKEN` to the complete token in the environment of the process that starts the daemon.
   If you keep the token in a private file, replace `tokenEnv` with `tokenFile` in the example and
   enter the file's absolute path.

4. Merge these entries into `~/.config/atc/config.json` on the daemon's machine. Put the connector
   ID in `secret` and assign the profile to a dedicated Claude entry. If this is your first explicit
   `agents` map, [add entries for the built-in agents](./agents.md#add-an-agent-profile) you still
   use. If this is your first explicit `targets` map, [add the local target](./targets.md) to keep
   it available.

   ```json
   {
     "targets": {
       "sprites": { "provider": "sprites", "tokenEnv": "SPRITES_TOKEN", "spritePrefix": "atc-" }
     },
     "authProfiles": {
       "claude-sprites": {
         "secret": "<connector id>",
         "host": "api.anthropic.com",
         "header": "authorization",
         "scheme": "bearer"
       }
     },
     "agents": {
       "claude-sprites": { "kind": "claude", "auth": { "profiles": ["claude-sprites"] } }
     }
   }
   ```

5. Run the daemon from an installed atc release.
   [Restart the daemon](../using-atc.md#restarting-the-daemon) to load the target. If a service
   manager starts it, restart it through that manager.

6. In the [spawn picker](../using-atc.md#spawning-a-session), choose the `claude-sprites` agent and
   the `sprites` target. Send Claude a prompt and check that it replies.

7. Sign in to the same organization with the
   [Sprites CLI](https://docs.sprites.dev/working-with-sprites/). Run `sprite list` and look for the
   new sprite with your prefix.

If the picker marks the target unavailable, check the token source on the daemon's machine and
confirm that the daemon runs an installed release.

If atc refuses the route, first confirm you picked `claude-sprites`. Check that the token belongs to
the connector's organization, that `secret` holds the connector ID, and that `spritePrefix` starts
with the policy's name prefix. The policy's name prefix can be shorter than `spritePrefix`. Every
sprite whose name starts with the policy's prefix can use the connector.

If Claude cannot answer after the session starts, check the connector's API key and access settings.

## Remove access

Save any files you need before you forget a top-level session. When you forget the session, atc
deletes the sprite and removes any sub-sessions on that sprite.

To keep the sprites and revoke their access to the connector, first check which other sprites use
the connector. Then open the connector's access settings in Fly.io and exclude the names of the
sprites that should lose access.

If a sprite remains after a
[target change](../../architecture/execution/targets.md#session-binding), find the sprite in the
original organization with `sprite list`. After you confirm the name and save any files you need,
delete the sprite with `sprite destroy -s <sprite name>`.

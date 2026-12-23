# Global configuration

Use the JSON file of the account running Scena. Resolve its path in this order:

1. `SCENA_CONFIG`, when set.
2. `$XDG_CONFIG_HOME/scena/config.json`, when `XDG_CONFIG_HOME` is absolute.
3. `~/.config/scena/config.json`.

The file applies across local profiles that use that path. The `default` object
holds the saved destination. Use `scena default show --json` to inspect it and
`scena default set` or `scena default clear` to change it. A local or Tailscale
choice contains only `destination`; a remote choice also contains `remote`
and, optionally, `organization` (UUID). The `notifications` object holds local
notification settings. If there is no saved destination, ask where to work.
Missing notification keys use the defaults below.

For direct edits, read the existing JSON first. Preserve unrelated keys and
objects, including the saved destination when changing notifications. Use a
valid JSON object with unique, double-quoted keys. If parsing fails, report the error
and leave the file intact. For a settings check, report the effective values without editing the file.
After an authorized change, reopen the file, verify the requested value, and
report the path and change. Keep unrelated configuration values private.

## Manage notifications

A request to mute one review belongs in that conversation's bell menu.
Signed-in hosted preferences belong to the user's browser. These are the
local defaults.

```json
{
  "notifications": {
    "web_toasts": true,
    "agent_replies": true,
    "system": false
  }
}
```

- Set `"web_toasts": false` to hide banners and keep the notification center.
- Set `"agent_replies": false` to silence new agent replies.
- Enable `system` only when the user explicitly asks for desktop notifications.
  The operating system can display the actor, target and first line of a message.
  Linux uses D-Bus. macOS can use its native service without installing
  `terminal-notifier`.

Check the bell in `scena --local` when the author wants to verify the UI.

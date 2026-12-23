# Choose a link

| Reader and task | Command and link |
| --- | --- |
| Author on the Scena host | `scena open <path> --local --agent` or `scena canvas open <board> --local --agent`. Give the private `browser_url` (`launcher_url` on older builds). |
| Author on an iPad or another Tailnet device | Open the HTML locally, then run `scena share private <review> --write`. For a canvas, run `scena canvas share <board> --tailnet --role editor`. |
| Guest on the Tailnet | Use `scena share private <review>` for reading HTML. Share a board with `--role commenter` for feedback or `--role viewer` for reading. Grant editor access only when the owner authorizes the guest to draw or arrange objects. |
| Hosted artifact or board | Use the server's app URL with the appropriate review or board ID. Check the reader's account and grants on authenticated hosting. |

Use `browser_url` from the CLI output, or `dns_url`/`ip_url` for older standalone
shares and `url`/`ip_url` for older board shares. Give both the DNS link and IP
fallback when available. Preserve the full fragment from the original command.
The browser removes it after opening. A plain local review URL opens a reader
session with no comment composer. A plain local board URL allows canvas edits
and canvas comments, but HTML comments need the private launcher. Use the
Scena shell as the primary result, including when you also deliver the HTML file.

Check `browser_access` and open the returned link in a fresh tab when a browser
tool is available. Verify **Ready** and access to the requested controls (Pick
element, Comment on artifact, Freehand, or the submission dialog). A fresh tab
must have the intended credentials. For local launchers, follow
[the browser instructions](browser-preview.md). Check from the
reader's device if possible, and say which device you verified.

Keep existing reviews and canvases on their original profile or server
across commands, even when the default changes. Pass `--local` for a local
resource and `--remote <url>` for a hosted one. For a peer board, use its full
`SCENA_BOARD_LINK`. If a reference has no known destination, check the saved
choice and ask the user for the location if necessary. If a private link is
missing its fragment, has expired, or fails access,
recover it from the original output or reopen/share it from the owner with the
intended role. If the owner stopped, reopen and issue a fresh link. Keep
credentials out of logs, screenshots and public reports.

## Check access before sharing

- Use the saved destination for new work unless the user explicitly chooses
  another. Before uploading an artifact, confirm the file, destination,
  organization and audience if the user has yet to authorize that upload.
  A saved destination alone does not authorize an upload. Use the explicit
  `--remote` flag for a confirmed upload from an agent shell.
  Use a named invite for a guest. Keep author links on the author's devices.
- For private hosting, confirm full access for everyone who can reach the
  service. Check the VPN or firewall policy separately. For accounts or
  internet access, require authenticated hosting with two HTTPS names.
- Keep sign-in codes, credentials and private URLs out of shared output.
  Use the [server checklist](https://scena.hypolabs.co/docs/hardening/) before
  changing access or storage.

## Choose how to open the review

- **Same desktop:** Run `scena open <path> --local --agent`.
  Open the private `browser_url` (`launcher_url` on older builds) in the author's browser on that machine.
  `scena open <path> --local` opens the author review directly.
- **Another device on a private network:** Run `scena open <path> --local --agent`.
  Use the printed review ID in `scena share private <review-id> --write` for the
  author to comment. For a LAN or another VPN, add `--ip` with the private
  address assigned to the Scena host. Give them the full `browser_url` and
  `ip_url` fallback. The fragment grants access to comment. Give the private
  link only to the author who requested it. For a read-only link to share,
  omit `--write`.
- **External guest:** When the author asks to share a review through a tunnel,
  run `scena share invite <review-id> --tunnel --name "<guest>"`. Send the full invite
  link only to its intended recipient. If the author requests `--pin`, share
  the PIN through a separate channel. Use `scena share revoke <invite-id>` to
  revoke access and `scena share stop <review-id>` to close the tunnel.
- **Hosted instance:** Use the server from the request or the saved remote
  destination. Check organization and access with the user as needed.
  - Publish a new review: `scena publish <path> --remote <url>`. Pass the chosen organization with `--organization <id>` when applicable, including the saved organization.
  - Publish a new revision to an existing review: `scena publish <path> --review <review-id> --remote <url>`.
  - List reviews or export portable HTML: `scena review list --remote <url>` and `scena review export <review-id> --remote <url>`.
  - Read or post in threads on demand: `scena threads list`, `scena threads show`, `scena threads comment`, and `scena threads reply` accept `--remote <url>` or use the saved server. Standalone `threads watch`, `threads ack`, and `threads dispatch` require a local review. Hosted canvases support `canvas requests watch` and `canvas requests dispatch`.
- **Other remote access:** Use a port forward the browser client already
  provides, if it preserves Scena's port and loopback origin. Otherwise
  tell the author the browser needs a route to the host. An SSH session
  alone does not give the browser that route.

When a browser tool is available, verify that the preview reaches **Ready**.
Use [the private launcher](browser-preview.md) for local browser
tools that need to comment. If you can only check from the Scena host, say so.

For a new local HTML review with comment delivery, use
`scena open <path> --local --agent` and read `id`. Set up the host's monitor
before handing over the review. Tell the author which session will receive
comments, or say that requests will stay in the queue.

Put the appropriate browser link first, then the review ID and source path.
Keep local launcher credentials private. Reopen with `scena open --review
<review-id> --local` if the owner restarted, then get a new Tailscale link if needed.

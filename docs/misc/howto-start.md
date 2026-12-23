# Start your first Scena review

[Install Scena](https://scena.hypolabs.co/docs/install/) on the computer with your HTML file.
If you installed the Scena skill, restart your coding agent and try a prompt
below. To choose in a terminal, run `scena start` for a sample or
`scena start ./proposal.html` for your file. If you saved a destination, use
`scena default clear` to forget it and choose again. To override it for one review,
pass a destination flag such as `--local` or `--remote URL`.

Your agent checks your saved destination first when you ask for a new review.
If you have no preference and your request leaves the destination open, it
asks where to work. Ask it to remember a choice for later reviews.

## Choose who can open the review

| What do you want to do? | Ask your agent | In the terminal |
| --- | --- | --- |
| Try Scena on this computer | “Open a sample Scena review here.” | Choose **This computer**. |
| Check a layout on a phone | “Share this review read-only over Wi-Fi.” | Choose **Private LAN or VPN**, then the computer's LAN address. |
| Review over Tailscale | “Open this review on my other Tailscale device.” | Choose **Tailscale** on the computer running Scena. |
| Use another VPN | “Share this review through my VPN.” | Choose **Private LAN or VPN** and use the VPN's private IPv4 address. |
| Invite someone outside the network | “Invite Ana to this review for seven days with a PIN.” | Open locally, then [create a guest invite](howto-local-review.md#invite-a-guest-through-a-quick-tunnel) with `scena share invite`. |
| Keep reviews on a home server | “Set up Scena on this host over Tailscale. I have no domain.” | Choose **New server** and **Private network** on the server. |
| Require sign-in inside a VPN | “Set up Scena behind our private HTTPS proxy with OIDC.” | Choose **New server** and **Authenticated**. Restrict both hosts to the VPN. |
| Require sign-in over the internet | “Set up Scena on this VPS with Google sign-in.” | Choose **New server** and **Authenticated**. Configure both public HTTPS names. |
| Publish to a running server | “Publish proposal.html to our Scena server.” Include its app URL. | Choose **Existing server** and enter the app URL. |

A LAN or VPN link shares one review while Scena runs on your computer.
Choose **Read only** for another reader. Keep the **Author link** on your own
devices. Anyone with that link can comment as you. A guest invite gives
someone their own name and lets you revoke access. It requires `cloudflared`.

## Keep reviews online when your laptop is off

Run [server setup](howto-self-host.md) on the machine that will stay online.
If you use SSH, the server's network interfaces and storage are the ones
that matter. Keep your source files on your laptop.

### Home server without a domain

1. Install Scena and Docker Compose on the server. Run `scena hosted setup`
   and choose **Private network**. Use the arrow keys to select the LAN or VPN interface.
   Press **E** on the summary to edit ports or the directory. To see address suggestions
   from an agent shell, run `scena hosted interfaces --json`.
2. Check who can connect before accepting. **Everyone who can reach this
   service has full access to every review.** Keep both HTTP ports private.
3. Deploy and keep the generated directory. On your laptop, connect to the
   same network and [check both ports](howto-hosted-review.md#check-from-the-reader-network).
4. Run `scena start` on your laptop, choose **Existing server** and enter
   the app URL. The default app port is 8787. Your browser uses 8788 for previews.
5. Open the printed review URL and post a comment. Close the SSH session
   and reload the review to confirm the server stays online.

If the page opens but the artifact does not load, check the preview port
from the laptop. If the server already runs, reuse its URL and existing storage.

### Private or public server with sign-in

Use [authenticated hosting](howto-authenticated-hosting.md) when readers
need separate accounts. The app and the HTML preview need distinct HTTPS
hostnames. [Provider-assigned names](howto-self-host.md#use-managed-https-names)
can work without a domain of your own. Both names must resolve and serve
trusted certificates from the reader's network.

Register the callback shown by setup with Google or your OIDC provider.
Store the secret in a private file on the server. Keep credentials and
administrator codes out of chat. The first administrator signs in and
completes bootstrap once. On the laptop, run `scena start --remote "$APP_URL"`
with the app URL, sign in and choose an organization.

Compose can start the server directly. For [Portainer](howto-portainer.md)
and [Fly.io](howto-fly.md), finish deployment on the platform after setup
writes the files.

## Run without prompts

These examples use the sample. Add a path after `start` to use your HTML.
Choose one command. Replace the example IP with an address on your computer.

```sh
scena start --local --headless --json
scena start --ip 192.168.1.20 --headless --json
scena start --tailscale --headless --json
```

To inspect a server plan, run this on the Docker host. Use the full-access
flag only after you have checked who can connect. The dry run writes no files.

```sh
scena hosted setup --headless --private-ip 192.168.1.20 \
  --accept-full-access --output scena-private --deploy --dry-run --json
```

[Deploy privately](howto-hosted-review.md#run-setup-headless) or
[plan a server with sign-in](howto-self-host.md#generate-a-compose-directory).
To publish to an existing server, set `APP_URL` to the app address.
For HTTPS, sign in first with `scena --remote "$APP_URL" auth login`.
Pass `--organization` with the organization ID if you belong to several.

```sh
scena start --remote "$APP_URL" --headless --json
```

Open the returned `browser_url` and confirm the artifact loads. Check
`browser_access` for the link's capabilities. Keep author links and command
output containing private links out of shared logs.

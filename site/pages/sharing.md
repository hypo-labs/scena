# Share a review

Keep a review on your machine and give someone a link while Scena runs.
Use `scena start` to open the sample or choose a sharing option. For an
existing review, use the review ID and choose a LAN, VPN, or guest link.

## Open on another private-network device

Replace `192.168.1.20` with the private IPv4 address on the author's computer.
Both devices must reach that address on the LAN or VPN.

```sh
scena share private "$review_id" --ip 192.168.1.20
```

The printed link gives read access. Add `--write` to generate an author link
for your own devices. Anyone with the full author link can comment as you.
To let someone else comment under their own name, [invite a guest](#invite-a-guest).

## Open on another Tailscale device

Connect both devices to the same tailnet. Set `review_id` to the ID printed by `scena open`.

```sh
scena share private "$review_id"
```

Open the DNS URL on the other device. Use the IP URL if the name fails to resolve.
This link gives read access to devices that can reach the Tailscale port.
Add `--write` for an author link on another device you own. Keep the full author
URL, including its fragment, private.

## Invite a guest

Install `cloudflared` on the machine running Scena and make it available on `PATH`. Start a Quick Tunnel and create an invite for your review.

```sh
scena share invite "$review_id" --tunnel --name "Ana" --pin --ttl 7d
```

Send the full invite URL to Ana, including the fragment. If you use `--pin`, send the six-digit PIN separately. The invite allows her to read, comment, and reply under the name you assigned. The default lifetime is seven days.

Scena reuses the active tunnel when you create another invite for the same review. Quick Tunnels are for temporary reviews and have no uptime guarantee.

## End access

List invites to find the invite ID. Set `invite_id` to the ID you want to revoke.

```sh
scena share list "$review_id"
scena share revoke "$invite_id"
```

Run `scena share stop "$review_id"` to close the tunnel for everyone on that review. Stopping Scena disconnects its tunnels and Tailscale links. To keep a review online when your machine is off, [publish to a hosted instance](/docs/publishing/).

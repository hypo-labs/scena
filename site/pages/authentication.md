# Authentication

Authors open local reviews through a private launcher. Guests use an invite. On a hosted instance, access depends on the server configuration.

## Local access

Run `scena open` as the owner to open the browser with author access. The private launcher and the author URL fragment grant comment and reply access. Keep both with the author. A reader on the exact local review origin can also resolve or reopen a thread.

The local CLI verifies the owner service before making privileged requests. Keep the [profile](/docs/profiles/) private.

## Guest access

A Quick Tunnel invite applies to one review and expires after its configured lifetime. An optional PIN adds a separate step for the guest. Anyone who holds the full invite link can use it if they also have the PIN when required. Revoke the invite to invalidate access. See [sharing](/docs/sharing/).

On Tailscale, reachability gives read access to the exposed review. The private `--write` link gives author access and should stay with the author.

## Hosted access

On a [trusted-network instance](/docs/self-hosting/), anyone who can reach the server can read, publish, comment, resolve threads, and download HTML. Keep the server on a private network.

## Google and single sign-on

For Google or another OpenID Connect provider, follow the [authenticated hosting guide](/docs/authenticated-hosting/). Use matching CLI and server versions.

<!-- hosted -->

### Sign in and publish

After the operator initializes the instance and bootstraps an administrator, connect the CLI to the application origin.

```sh
export SCENA_REMOTE=https://reviews.example.org
scena auth login
scena auth status
scena org list
```

For a new team, an administrator can run `scena hosted first-review --create-organization Product` to create the organization and publish a sample.

For an existing team, set `ORG_ID` to the target organization's ID, then publish as an editor.

```sh
scena publish ./proposal.html --organization "$ORG_ID"
```

### Manage who signs in

Authenticated hosting starts with invitation-only sign-in. An administrator
can open **Administration** from the account menu, create a one-time
invitation for a verified email address and provider, and copy the link.
Invitations expire after seven days. **Sign-in & access** also supports a
Google Workspace domain or explicit open sign-in.

Existing accounts retain access on upgrade. Administrators can disable an
account and revoke its browser, CLI, and automation credentials.

### Grant access

In **Manage access**, assign Viewer, Commenter, or Editor. Permission to manage access is separate. Invitations and access requests let the owner check a reviewer's identity before granting access. An administrator who manages a review can include sign-in access in the same invitation.

A public link points to the selected HTML revision. Publishing a new internal revision leaves that link pinned to the original version.

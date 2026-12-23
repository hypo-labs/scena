# ADR 0011 — Hosted identity and resource access

**Status** Accepted.

Use OIDC for identity and map `(issuer, subject)` to a stable Scena user. Verified email can identify an invitation, with explicit approval for an unbound account. Scena owns organization membership, role grants, and revocable browser, CLI, and scoped automation credentials. Bootstrap binds the first administrator with a single-use local credential before Scena creates the first account.

New accounts require a one-time invitation tied to a provider, issuer and verified email. Administrators can also allow an exact Google Workspace domain from the validated hosted-domain claim or enable open sign-in. Upgrades preserve existing accounts. Scena checks admission and issues credentials in one write transaction. Disabling an account revokes its credentials and pending CLI handoffs.

Admission alone grants no organization or review access. [ADR 0015](0015-organization-membership.md) defines how an organization invitation or a Workspace rule can add a member during sign-in. An administrator who manages a review can include a review grant in a provider-bound invitation. Scena records the grant when the recipient accepts. An email match alone cannot merge accounts or confer organization membership.

Browser sessions use host-only, Secure, HttpOnly cookies on the app origin. Validate write origin and CSRF protection. Bind login transactions to their browser, provider, return path, state, nonce, and PKCE verifier. Validate token signature, issuer, audience and lifetime before creating a session. CLI and automation credentials have independent scopes and lifetimes. Scena uses provider public keys for token verification and client secrets for provider authentication. Reassess [RUSTSEC-2023-0071](https://rustsec.org/advisories/RUSTSEC-2023-0071.html) if the OIDC dependency or signing-key usage changes.

Each authenticated artifact or canvas belongs to one organization. Its effective role combines authorized direct grants, organization audience, and approved canvas placements. Manage access is independent of Editor. Organization administrators have an explicit, audited recovery action. Ordinary reads follow the same artifact policy for all users.

Authorize every protected surface, including revision history, exports, streams and preview tickets. Resolve identity, resource, and action in the write transaction. Filter inaccessible rows and counts. On loss of access, revoke future reads and protected event delivery. Keep access requests scoped to the requesting user until approval.

A public link pins one approved revision and title under a separate publication identity. Only a manager can publish or withdraw it. Withdrawing stops future delivery. Internal discussions and identities remain protected. The [preview contract](0003-isolated-preview.md) applies to public and private revisions.

Trusted private hosting grants access by network reachability. An explicit migration upgrades a trusted store into authenticated mode, preserving resource history and preventing the old mode from reopening it.

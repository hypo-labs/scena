# RFC 0002 — Hosted security and rollout

**Status** Historical implementation contract for the [authenticated hosting design](https://github.com/hypo-labs/scena/pull/25). See [ADRs 0010 through 0012](../adr/readme.md) for the accepted identity, access, and publication decisions.

## Context

A team publishes an internal review and invites one external reviewer. Its
operator needs to upgrade a trusted-network install without losing discussion.
The existing server has separate app and preview origins. Clients on that
network share permissions. The authenticated mode adds a server-side boundary
to every operation that handles review data.

## Identity and sessions

The operator configures one or more named OIDC issuers. The Google preset
supplies issuer configuration to the same client path as generic OIDC. Use a
maintained Rust OIDC implementation for discovery, key rotation, verification,
and the authorization-code exchange. Evaluate the dependency against the
project's MSRV and dependency policy during Forge 2.

Bind each short-lived, single-use login transaction to its browser, provider,
return path, state, nonce, and PKCE verifier. Match the configured issuer
exactly. Validate the ID token signature, issuer, expected audience, lifetime,
and nonce before issuing a session. Preserve a safe same-origin review return
path and reject a reused or expired transaction. Use the exact configured
callback. [OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html) ·
[OAuth security BCP](https://www.rfc-editor.org/rfc/rfc9700.html) ·
[Google web flow](https://developers.google.com/identity/protocols/oauth2/web-server).

Identify a provider account by `(issuer, subject)` and map it to a stable
Scena user ID. Bind an invitation to a user ID only when the manager selects
that identity. A recipient of an email-only invitation needs a verified address
and manager approval. A combined instance and review invitation can grant
review access on redemption when an instance administrator with review
management permission issues it. It binds the verified email to the configured
provider and issuer. Matching email cannot merge accounts or grant
organization membership.
Use a local one-time bootstrap credential to bind the first instance admin.
Consume it and record the assignment in one transaction.

Keep opaque session credentials on the app host with a Secure, HttpOnly,
host-only cookie. Store a digest, expiration and revocation state server side.
Protect browser writes with origin and CSRF checks. Logout invalidates the
session and associated protected streams and tickets. CLI login opens the
external browser and binds a one-time exchange to the CLI flow. Store the
resulting revocable credential per instance. Automation uses separate scoped
and expiring credentials. [OAuth for native apps](https://www.rfc-editor.org/rfc/rfc8252.html).

## Resource and action contract

Resolve the request to one trusted principal, organization, artifact, and
action. Where an action changes state, resolve authorization and write under
the same database transaction. Use a concealed denial for direct lookups when
the caller has no visibility. An authenticated person with a review link can
submit an access request without receiving protected metadata. Use the same
action rules for browser and CLI paths.

While a requester awaits access, the client may poll a requester-only status
endpoint for that person's request. Return only the request status. On
approval, fetch the review again under the normal Viewer rule.

| Surface | Minimum permission and evidence |
| --- | --- |
| Review list, counts and lookups | Show only authorized artifacts. Omit inaccessible rows and their counts, including indirect thread lookups. |
| Review, revisions, download, export | Viewer on the artifact. Include the internal conversation according to that permission. |
| Preview ticket and preview response | Viewer, or prior approval of the exact public revision. Recheck current access at ticket redemption. |
| Review events | Viewer for initial subscription and delivery. Terminate on expiration or loss of access. |
| Comment and reply, including agent routes | Commenter and, for automation, matching credential scope. Record the actor from the authenticated principal. |
| Publish a revision, resolve, reopen or reattach | Editor on the existing artifact. Preserve IDs and idempotent retries. |
| Create an artifact | Active organization membership. Create a restricted artifact and its initial Editor and Manage access grant together. |
| Observation | Authorize requesting observers and submitting clients against the review and action. Bind and expire each observation request. |
| Request access and redeem an invite | Authenticated request scoped to one artifact. Record redemption and the corresponding grant together. |
| Set audience, alter grants, approve requests, publish or withdraw publicly | Manage access on the artifact. Record the authorization change in the audit log. |
| Change organization roster and policy | Organization owner or delegated admin. Maintain at least one owner. An explicit audited recovery may reassign artifact administration. |

Test each rule with a second organization and a principal that lacks the
permission. Test direct grants that raise an organization role, delegated
managers without Editor, read-only agents, last-owner protection, concurrent
invitation redemption, and revocation while sessions and streams are active.
Test both outcomes of grant removal. Inherited access keeps the authorized
view with the reduced capabilities. Loss of Viewer clears protected state.
Use the current hosted router as the initial inventory. Add new endpoints
to the matrix before merging the PR that introduces them.

| Current route | Authenticated policy |
| --- | --- |
| `GET /healthz` and `GET /assets/{name}` | Public health and static assets only. |
| `GET /` and `GET /reviews/{id}` | Public app shell. The client obtains protected state through authorized endpoints. |
| `GET /api/reviews` | Filter review rows and counts by principal. |
| `GET /api/reviews/{id}` and `GET /api/reviews/{id}/export` | Require Viewer. |
| `GET /api/reviews/{id}/events` | Require Viewer for subscription and delivery. |
| `GET /preview/{artifact}/{revision}` | Require an exact revision ticket. |
| `POST /api/reviews/{id}/observations/{request}` | Require a valid scoped observation request and current permission. |
| `POST /api/reviews/{id}/threads` and `POST /api/reviews/{id}/threads/{thread}/replies` | Require Commenter. |
| `POST /api/reviews/{id}/threads/{thread}/attach` and `POST /api/reviews/{id}/threads/{thread}/{action}` | Require Editor for reattach, resolve and reopen. |
| `POST /api/reviews/{id}/agent/threads` and `POST /api/threads/{id}/{thread}/agent/replies` | Require Commenter and matching automation scope for service credentials. |
| `GET` and `POST /api/threads/{id}/{thread}` | Require Viewer and scope for service credentials. |
| `POST /api/publish` | Require organization membership for a new artifact or Editor for a new revision. |

The authenticated server adds these routes. In the table, `/access`
abbreviates `/api/reviews/{id}/access`. Every management write records the
actor, credential, resource and subject in the same transaction.

| Route | Permission and resource |
| --- | --- |
| `GET /api/organizations` | List the caller's memberships. An instance admin can also identify organizations that need a first owner. |
| `POST /api/organizations` | An instance admin creates the organization and assigns its first owner. |
| `GET /api/organizations/{org}/members` and `POST /api/organizations/{org}/members/{user}` | An organization owner or admin reads or changes the roster. Only an owner can change an existing owner or appoint another. An instance admin can appoint the first owner after migration. |
| `POST /api/organizations/{org}/recover/{review}` | An organization owner or admin can restore Manage access to a named member for a review in that organization. |
| `GET /access` and `GET /access/people?q=...` | Manage access opens the review's roster, pending requests and invitations. Search covers the artifact's organization. |
| `POST /access/grants`, `POST /access/grants/{user}` and `POST /access/audience` | Manage access changes direct roles, delegated management or the inherited organization role. |
| `GET /access/request` and `POST /access/request` | A signed-in person can submit a request and poll their own status. |
| `POST /access/requests/{request}` | Manage access approves or declines a pending request for this review. |
| `POST /access/invitations` and `POST /access/invitations/{invitation}` | Manage access creates or revokes a scoped invitation. |
| `POST /access/redeem` | The signed-in claimant needs the invite token and the verified address. A known invitee must also match the bound user ID. Other claims require manager approval. |
| `POST /api/reviews/{id}/preview-ticket` | Viewer can request a single-use ticket for an existing revision. |
| `POST /api/reviews/{id}/automation` and `POST /api/reviews/{id}/automation/{credential}/revoke` | A person can issue a credential for one review at or below their effective role. Its issuer can revoke it after losing review access. |

## Preview and public publication

Route app and preview requests by configured canonical origins through a
trusted proxy. Keep direct backend ingress closed. The session cookie stays
on the app host. Give the preview host only a short-lived exact revision
ticket. Consume it atomically and recheck the associated session or public
publication. Keep ticket values out of access logs, referrers and caches.
Reuse the isolated review frame and its validated bridge. A connected client
clears protected state when it loses access.

A public publication has its own link and pins one immutable revision.
Compare the reviewed revision and title in the same transaction so an
editor's title change cannot alter a manager's publication.
Authorize its creation and withdrawal with Manage access. Keep public HTML
and the approved title on that surface. Omit the internal conversation,
participant identities, counts and revision history. Withdrawal stops new
responses and ticket redemptions. Previously delivered content remains with
the recipient. Rate-limit public page and preview traffic separately.
Bound outstanding single-use tickets in the database.

## Upgrade and release

Use a dedicated SQLite hosted volume. Preserve review IDs, revision bytes,
thread and reply IDs, anchors, and historical attribution. The explicit
migration requires the operator to stop the trusted server before backing up
and converting the volume. It names the target organization and upgrades the existing
`storage_mode` marker in the same transaction. Update its schema to admit the
new mode. Test the legacy binary against the migrated copy and require startup
to fail. Rehearse the supported rollback path on a pre-migration backup in
an isolated environment. Invalidate restored browser sessions, CLI
credentials, and automation credentials. Verify that each previous credential
fails against the restored instance.

Authenticate with a real generic issuer and local accounts before Google is
available. Automation can use an isolated deterministic issuer to exercise
the same HTTP flow. Capture the actual browser and CLI results. Before public
rollout, qualify both real providers, two HTTPS origins, live revocation,
public pinning and withdrawal, and a clean install and restore. Use a dedicated
pilot volume. Apply production migration and enable public ingress only with
operator approval.

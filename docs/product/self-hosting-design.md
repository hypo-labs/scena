# RFC 0001 — Authenticated self-hosting

**Status** Historical design. Authenticated hosting landed in [PR #25](https://github.com/hypo-labs/scena/pull/25). See the [authenticated hosting guide](../misc/howto-authenticated-hosting.md) for setup and commands.

A team runs Scena on its server. An author publishes from the CLI, invites an
external reviewer, and keeps the review online when their computer is off. After
the review, a manager can publish one approved revision for anyone to open.

The current hosted mode assumes a trusted private network and gives reachable
clients the same access. We propose adding application-level identity and
permissions. A private installation can use the same policy as an
Internet-facing installation. Private network routing adds another boundary.
[Current hosted mode](../misc/howto-hosted-review.md)

The [security RFC](../architecture/rfc/0002-hosted-security.md) records the server requirements. The [hosted login QA guide](../misc/howto-test-hosted-login.md) covers the implemented flows.

## Install and connect an identity provider

Keep one Scena process and one dedicated SQLite volume. A reverse proxy serves
two HTTPS names. The app origin handles login, UI, API and events. The preview
origin serves isolated artifact HTML. Keep direct backend ingress closed. Use
configured canonical origins for redirects and allow forwarded information only
from a configured proxy.

The reference install should include Compose, a proxy example and a short
preflight. The operator supplies hostnames, a durable volume, an OIDC client ID
and a mounted secret. Authenticated mode fails closed if the configuration is
incomplete. The operator verifies TLS and routing on both origins, ownership of
the data directory, login with a real account, and live review updates before
opening access.

Use OpenID Connect for identity. Google is a preset for the same OIDC client as
a compatible generic issuer. An operator can use a self-hosted provider for
local accounts, password recovery and MFA. Scena owns its users, sessions and
grants. The provider owns credentials. A database connection alone does not
supply an identity provider.

In Google Auth Platform, the operator sets Branding and Audience, then creates
a Web application client. Register the exact app callback. The proposed path
is `/auth/callback/google`, with a separate alias for each issuer. Mount the
client secret in Scena and test sign-in before granting access.

An internal Google Workspace audience fits a team-only pilot. An external
audience supports accounts outside that organization. Google's Testing allowlist
has an exception for basic identity scopes. Scena grants access through its own
invitations and memberships. A private deployment needs a callback the browser
can reach and a domain that meets the provider's rules. Scena needs outbound
access to the issuer.
[Google web server flow](https://developers.google.com/identity/protocols/oauth2/web-server) ·
[Google app states](https://developers.google.com/identity/protocols/oauth2/production-readiness/overview)

A local, one-time bootstrap binds the first instance administrator to a
verified identity. That administrator creates an organization and its first
owner. Server-side sessions map the issuer and subject to a Scena user ID.
Email and domain can guide eligibility. Membership and grants require an
explicit decision. Linking accounts requires proof of both identities or an
audited recovery.

For the first internal acceptance run, configure a generic OIDC issuer with
local test accounts. Use the same login, session, and redirect code as Google.
This gives operators a way to rehearse the flow before registering a Google
client. The public rollout requires a separate run with real Google accounts.

The CLI uses browser login and stores a revocable Scena credential per
instance. Start with an external browser and a loopback return. Document
device authorization for a terminal reached through SSH. Give automation a
separate, expiring credential with explicit action and resource scopes.
[OIDC Core](https://openid.net/specs/openid-connect-core-1_0.html) ·
[OAuth security BCP](https://www.rfc-editor.org/rfc/rfc9700.html) ·
[OAuth for native apps](https://www.rfc-editor.org/rfc/rfc8252.html)

## Share and collaborate

Every hosted artifact belongs to one organization. Owners and admins manage the
roster and organization policy. They use the artifact's access rules for
ordinary reading. Recovery of an artifact is an explicit, audited operation.
An owner can delegate administration while the organization retains at least
one owner.

An active organization member can publish a new artifact to that organization.
The creator starts as Editor and holds Manage access. The CLI selects the
organization explicitly when the saved connection has multiple memberships.
New artifacts start with the Specific people audience. The existing artifact
determines the organization when an editor publishes another revision.

| Artifact audience | Access |
| --- | --- |
| Specific people | Named grants. A person outside the organization can accept an invitation for one artifact. |
| Organization | Active members receive the configured Viewer or Commenter role. A direct grant can raise that role. |
| Public | Anyone who can reach the public link can open the approved HTML revision. Private grants continue to govern internal collaboration. |

| Artifact role or capability | Actions |
| --- | --- |
| Viewer | Open and download authorized revisions and read the internal conversation when granted. |
| Commenter | Add comments and replies in addition to Viewer actions. |
| Editor | Publish internal revisions and resolve, reopen or reattach threads in addition to Commenter actions. |
| Manage access | Change visibility, grant or revoke access and approve a public revision. This capability is granted separately from Editor. |

Bind a known invitee to a Scena user ID. For an unknown invitee, authenticate
first and let a manager confirm the identity before granting access. Store
invite hashes, expiry, scope and redemption state. Record redemption and the
grant together. Attribute new comments and publications to user or service
identities. Preserve names on historical comments.

In **Manage access**, the directory search lists active members of the
artifact's organization. The manager can select multiple people by name or
email across searches, then assign one role. Existing external collaborators
appear in **People**. To reach a new external reviewer, use a scoped invite or
let them ask for access from the review link. An exact external email starts
an invitation without revealing accounts elsewhere on the instance.

The sign-in screen lists configured providers. A single provider uses one
button. The compact header includes a color theme menu. The review toolbar opens
**Manage access**, with **People** and **Requests** styled like the Inbox
filters. On mobile, **Add people** uses the Inbox drawer and expansion control.
Approved requests return the reviewer to the original review. Removing a
direct grant can leave access through the organization. Apply the remaining
role to the open page. Clear the protected preview and conversation when
effective Viewer access ends.

Public publishing pins an approved revision under a separate link. An editor
can continue revising internally while that link serves the approved bytes.
The public view exposes the approved artifact and title. Internal discussion,
participant identity, counts and revision history remain restricted. A manager
can withdraw the public link. Bytes already delivered remain with the recipient.
The organization-wide dashboard remains a separate [backlog item](../../BACKLOG.md).

## Enforce the same policy on every surface

Authorize on the server for each read or mutation, including listings, index
counts, revisions, exports, agent actions, observation requests and SSE.
Resolve the artifact and organization together. Mutations check access and
write in one transaction. The UI reads capabilities from the server for its
controls.

Keep the browser session on the app host. Protect cookie-backed writes with
CSRF and origin checks. The app issues a short, single-use preview ticket for
the exact revision after authorization. The preview host checks the ticket and
current session or publication, then serves the sandboxed HTML. Keep app
credentials out of the preview. Limit cache, referrer and log exposure.

A membership, grant or session change invalidates protected preview requests
and event streams. Clients clear protected state when they lose access.
Rechecking at delivery covers expired sessions and delayed invalidation.
Rate limits, request limits and quotas bound resource use. Record access
changes, publications and recovery without credentials or content in logs.
[Authorization checks](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html) ·
[Current preview isolation](../architecture/adr/0003-isolated-preview.md)

## Docs to ship with the pilot

| Document | Reader and verified path |
| --- | --- |
| Authenticated quickstart | An operator starts a clean instance, creates their first organization, invites a reviewer and publishes from the CLI. |
| Google sign-in | An operator registers the OAuth client, verifies the exact callback and tests private and public routing as applicable. |
| Generic OIDC | An operator connects a reference issuer with a local account and tests account linking and logout. |
| Remote CLI | An author signs in, publishes a revision and verifies scope and removal from another device or terminal. |
| Upgrade, backup and recovery | An operator moves an existing hosted database to a restricted organization, checks stable IDs and history, and restores into an isolated instance. |
| Troubleshooting | An operator diagnoses TLS, DNS, callback, membership, preview, SSE and storage errors using a preflight and a symptom table. |

Ship a `scena-self-host` skill alongside these guides. A coding agent uses it
to inspect the target host, choose the supported installation path, and follow
the operator guides for DNS, TLS, storage, OIDC, and the first administrator.
The skill walks the agent through its checks and points out steps the operator
performs in the provider console. The guides own the commands and requirements.

## Release checks

1. Validate Google and one generic OIDC issuer with a local account. Cover
   login transactions, stable identity and explicit role assignment.
2. Migrate a copy of a hosted database, assigning it to a restricted
   organization. Keep review IDs, revisions, conversations and historical
   attribution. Restore and invalidate restored credentials.
3. Prove isolation between two organizations and permissions for each role.
   Test invitation approval and revocation during active browser and CLI work.
4. Deploy with two real HTTPS origins. Verify that a public release stays pinned
   when an editor publishes internally. Withdraw it while visitors are online.
5. Run the clean install and restore guides outside the development environment.
   Use `scena-self-host` to repeat the install with a coding agent. Verify
   browser and CLI paths and review the public rollout before opening it.

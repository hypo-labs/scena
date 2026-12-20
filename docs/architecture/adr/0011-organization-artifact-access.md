# ADR 0011 — Organization ownership and artifact access

**Status** Accepted for authenticated hosting.

## Context

Each hosted review has an authority and an editable source elsewhere. An
organization needs to own the hosted artifact while letting a reviewer
outside its roster collaborate on one review.

## Decision

Assign every authenticated hosted artifact to one organization. A direct
grant names a Scena user. The organization audience can supply Viewer or
Commenter to active members. Direct grants and approved canvas placements can raise that role. See [ADR 0013](0013-collaborative-canvas.md) for the canvas policy. Keep Manage
access separate from Editor. Organization administration and artifact
recovery use distinct actions. As a result, a roster administrator uses the
same rules as other users for ordinary reads.

Use one server policy for every surface that handles protected review data.
Resolve organization, artifact and action together. Authorize writes in the
same transaction as the change. Clients use the returned capabilities to show
available actions. An authenticated person can request access with the link.
Require an explicit grant for access. Owners and admins can perform
an audited recovery without granting routine access to every artifact.

## Consequences

An editor can publish an internal revision while another person manages
access. Scoped invitations and the people directory preserve organization
boundaries. Migrate older hosted artifacts to a restricted organization and
preserve the review history. Use a distinct persisted storage mode that
current trusted-hosted binaries refuse to open.
[Deployment authority](0005-deployment-modes.md) ·
[Hosted security RFC](../rfc/0002-hosted-security.md).

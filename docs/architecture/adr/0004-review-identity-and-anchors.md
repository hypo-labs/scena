# ADR 0004 — Review identity, anchors, and authority

**Status** Accepted.

Artifact, review, thread, and revision identities are separate. A review has one authority for its conversation and accepted revisions. A revision identifies immutable HTML bytes. Copying an artifact can create an independent review even when the bytes match.

The local profile owns the review while the author edits their files. Peer links grant scoped access to that same review while the owner process runs. Hosted publication creates an independent review on the selected server. Later publication to that review preserves its identity and conversation. The editable source stays with the author.

Authorize local writes through the owner CLI or a scoped browser capability. The same-origin loopback reader can resolve or reopen threads. Private author links, guest invitations, and canvas capabilities have distinct scopes. Hosted access follows [ADR 0011](0011-organization-artifact-access.md).

Capture and retain the original target evidence with each thread. Authored anchor IDs belong to one artifact and keep their meaning across revisions. For generic elements, use a locator with corroborating context. For text, use a quote and surrounding context. Reattach only when evidence supports a unique match. Keep the original context when a target disappears, becomes ambiguous, or cannot be verified. Manual reattachment changes the current location and preserves the original reference.

Capture evidence when the reviewer confirms a selection. Some stylesheets and embedded fonts prevent collecting complete anchor evidence. If the bridge can verify the selected text is visible, retain its bounded quote and any verified surrounding text as incomplete evidence. Within the same revision, a unique quote at the containing element can recover its location after rechecking visibility. Across revisions, require verified surrounding text. Keep the saved quote and omit the pin when the bridge cannot distinguish two matches.

For an element with incomplete evidence, the bridge can save a fingerprint of its tag, ID, classes, role and ancestry. Exclude text, URLs and form values from the fingerprint. Save a short label separately when it passes the automatic visibility checks, even if the structure is unique.

Require the same revision and path. Recheck visibility, the fingerprint and all saved text. If the structure repeats, only a unique verified quote can confirm the match. Count hidden copies and labels wrapped in other elements. If the pick was ambiguous from the start, a dashed pin can mark the exact node in the current document. Clear a confirmed pin when the evidence changes.

A comment from an outdated preview retains its draft and requires selection in the current revision. Replies belong to the existing thread. Writes use stable attempt identities so retries recover the accepted result without duplicating feedback.

## Transfer an existing review

The author can transfer a file-backed local review to a hosted instance. Scena
keeps the source path in the local profile and creates one hosted review with
the accepted conversation and all retained HTML revisions. The transfer keeps
the message order, timestamps, display authors, lifecycle, original targets,
and current attachments. Local access credentials, invitations, agent delivery
state, and source paths stay local. Connection approvals must be granted again
on the destination.

Scena checks the review's [agent queue](0008-agent-comment-delivery.md) in the
same transaction that freezes the local history. If a request is pending,
Scena returns its thread reference and leaves the review writable. The author
can retry once the local consumer acknowledges every request. The destination
receives the comments without queuing them again.

Older transfers can leave pending requests in a frozen review. The local
owner can still read and acknowledge those requests. An acknowledgment changes
only the local delivery receipt, even while a transfer is in progress.

Before sending any data, the local profile records the transfer ID, destination,
and selected organization in a transaction, along with the exact manifest chunks. Local conversation and revision
writes pause at that point, including writes from peer links and agents. Saves
to the source file can continue. The frozen history stays available for reading.
The transfer record survives restarts.

The destination stages validated immutable revisions and bounded manifest chunks
under the transfer ID. The final transaction verifies the manifest digest and
chunk sequence against the staged revisions,
creates the review, and records its receipt. Retries use the same ID and
recover the same receipt. Authenticated hosting scopes the transfer to the
account and organization and grants initial access only to the publisher.
Trusted-network hosting requires explicit consent to its network-wide access.
The destination does not receive local filesystem paths or credentials.

Cancel asks the destination to record a cancellation before reopening local
writes. If the commit has already won, the destination returns its receipt
and the local profile completes the handoff. If the destination cannot be
reached, the frozen local history remains available and the author can retry.
The original publisher can cancel or retrieve a committed receipt after losing
organization membership. Canceled IDs cannot commit. A committed receipt cannot create a second review,
even if the hosted review is later deleted.

After the local profile records the receipt, the hosted instance owns the
review. The local review becomes a read-only record and provides a link to the
hosted review. Publishing reads the current local source and updates the same
hosted review using the publisher's current destination credentials. Scena keeps
a local preview copy of the acknowledged hosted revision without changing the
frozen conversation or its accepted revision. Subsequent
local file saves remain drafts until the author publishes them.

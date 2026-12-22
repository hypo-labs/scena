# ADR 0004 — Review identity, anchors, and authority

**Status** Accepted.

Artifact, review, thread, and revision identities are separate. A review has one authority for its conversation and accepted revisions. A revision identifies immutable HTML bytes. Copying an artifact can create an independent review even when the bytes match.

The local profile owns the review while the author edits their files. Peer links grant scoped access to that same review while the owner process runs. Hosted publication creates an independent review on the selected server. Later publication to that review preserves its identity and conversation. The editable source stays with the author.

Authorize local writes through the owner CLI or a scoped browser capability. The same-origin loopback reader can resolve or reopen threads. Private author links, guest invitations, and canvas capabilities have distinct scopes. Hosted access follows [ADR 0011](0011-organization-artifact-access.md).

Capture and retain the original target evidence with each thread. Authored anchor IDs belong to one artifact and keep their meaning across revisions. For generic elements, use a locator with corroborating context. For text, use a quote and surrounding context. Reattach only when evidence supports a unique match. Keep the original context when a target disappears, becomes ambiguous, or cannot be verified. Manual reattachment changes the current location and preserves the original reference.

Capture evidence when the reviewer confirms a selection. Some stylesheets and embedded fonts prevent collecting complete anchor evidence. If the bridge can verify the selected text is visible, retain its bounded quote and any verified surrounding text as incomplete evidence. Within the same revision, a unique quote at the containing element can recover its location after rechecking visibility. Across revisions, require verified surrounding text. An ambiguous match keeps the original quote and asks the reviewer to replace the attachment.

A comment from an outdated preview retains its draft and requires selection in the current revision. Replies belong to the existing thread. Writes use stable attempt identities so retries recover the accepted result without duplicating feedback.

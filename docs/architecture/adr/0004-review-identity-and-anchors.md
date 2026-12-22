# ADR 0004 — Review identity and comment anchors

**Status** Accepted

## Context

An artifact can be copied, edited, or opened in another chat. A review thread has to retain what the author saw. An HTML document can also show different content at the same source revision.

## Decision

Persist separate artifact, review, and thread identities. Scope thread reads and writes to their review. Identify an accepted HTML revision by its bytes and capture a bounded snapshot of the original target at comment time. Store that evidence independently of later target matches.

Support element picking and native text ranges. Reuse authored anchor IDs while they identify the same thing and retire them on removal. For unmarked elements, match a locator with context. For text, use a quote with surrounding text and a containing element. Reattach automatically only when the evidence supports one match. Keep a thread visible and explain ambiguous, missing, and temporarily unavailable targets.

Capture evidence when the reviewer confirms a selection. Some stylesheets and embedded fonts prevent collecting complete anchor evidence. If the bridge can verify the selected text is visible, retain its bounded quote and any verified surrounding text as incomplete evidence. Within the same revision, a unique quote at the containing element can recover its location after rechecking visibility. Across revisions, require verified surrounding text. An ambiguous match keeps the original quote and asks the reviewer to replace the attachment.

## Consequences

Reordering a well-identified target can preserve its thread. Copying a file can start a separate review even with identical bytes. A draft from an older revision keeps its text and asks the reviewer to pick again. Manual reattachment changes the current location while preserving the original reference. [Inspect interaction](../../product/review-ui.md)

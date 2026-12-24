# Review

A review keeps the history of an HTML document and the feedback people leave on it.

## Language

### Document and history

**HTML artifact**:
The portable document an author creates or imports. Use “artifact” when the context already identifies HTML.
_Avoid_: Review, canvas

**Review**:
A history of accepted **Revisions** and **Threads** for an **HTML artifact**. Two reviews can start from identical HTML.
_Avoid_: File, preview, session

**Revision**:
The exact HTML accepted at a point in a **Review**.
_Avoid_: Draft, version

**Preview**:
A running view of one **Revision**. Two previews can show different interaction states.
_Avoid_: Revision, screenshot

**External connection**:
Permission for a **Preview** to contact an approved destination for the current **Revision**, subject to the viewer’s consent.
_Avoid_: Canvas connection

**Transfer**:
A handoff of a local **Review** and its retained history to a hosted instance. The local record becomes read-only.
_Avoid_: Publish, share

### Feedback

**Thread**:
A conversation that starts with a **Comment** and includes its **Replies**. It can be open or resolved.
_Avoid_: Request, notification

**Comment**:
The opening message in a **Thread**.

**Reply**:
A subsequent message in a **Thread**.

**Target**:
The element or text a **Thread** refers to.

**Anchor**:
Evidence that identifies a **Target** when the document changes.
_Avoid_: Pin

**Attachment**:
The saved association between a **Thread** and a **Target**. Replacing it preserves the original reference.

**Pin**:
A visible marker for a **Thread** at a location in the **Preview**. A thread can survive without a pin.
_Avoid_: Anchor, target

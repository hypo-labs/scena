# Glossary Map

## Contexts

- [Review](contexts/review/GLOSSARY.md) owns accepted HTML revisions and feedback on the document. See [ADR 0004](docs/architecture/adr/0004-review-identity-and-anchors.md).
- [Canvas](contexts/canvas/GLOSSARY.md) owns the arrangement, drawings, presentation and feedback on the layout. See [ADR 0013](docs/architecture/adr/0013-collaborative-canvas.md).
- [Access](contexts/access/GLOSSARY.md) decides who can open or change an item. See [ADR 0011](docs/architecture/adr/0011-organization-artifact-access.md) and [ADR 0015](docs/architecture/adr/0015-organization-membership.md).
- [Agent delivery](contexts/delivery/GLOSSARY.md) tracks requests and form submissions independently of conversations. See [ADR 0008](docs/architecture/adr/0008-agent-comment-delivery.md).

## Relationships

- **Review → Canvas**. Two placements of one review share HTML revisions and threads. Each preview has its own interaction state. An area comment belongs to the canvas even when the area covers both previews.
- **Access → Review and Canvas**. An organization can own both. Sharing a canvas can grant access to the reviews behind approved HTML placements. A nested canvas requires its own access check.
- **Review and Canvas → Agent delivery**. A comment on embedded HTML stays in the review. Sending it from the canvas creates a request in the canvas queue. Resolving the thread and acknowledging the request are independent.
- **Review → Access**. A public link pins a revision. A new revision can appear in every placement while the public link still shows the old one.

## Names across screens

**Home** combines HTML artifacts and canvases. Use **item** when both qualify. **All items** and **My items** omit separate entries for reviews on exactly one accessible canvas. **With comments** counts items with threads, including those reviews. **Open only** filters the results. The badge counts items before that filter.

Use **Threads** for the control and **Inbox** for the list it opens. A notification can be unread after someone resolves the thread. Reading it changes only the recipient's read status.

Use **canvas** in prose. Existing names such as `BoardSummary`, `/boards/`, `board_url` and `SCENA_BOARD_SESSION` refer to a canvas. Preserve literal identifiers and historical commands. A canvas version tracks layout edits. An HTML revision identifies document content.

For user examples, see the [public glossary](site/pages/glossary.md). The [domain-modeling skill](.agents/skills/domain-modeling/SKILL.md) comes from [Matt Pocock's skills](https://github.com/mattpocock/skills/tree/688f28b1fffc493a91d0d92f4a41ec1a8a853194/skills/engineering/domain-modeling).

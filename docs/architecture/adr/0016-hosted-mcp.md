# ADR 0016 — Remote MCP on authenticated hosts

**Status** Proposed.

A chat client can publish HTML and respond to review feedback without a local checkout. Serve one stateless [Streamable HTTP](https://modelcontextprotocol.io/specification/latest/basic/transports) endpoint on the authenticated app origin. Opt in per deployment. The local launcher, preview host and trusted private server have no connector routes.

## Where operations live

The CLI uses the authenticated HTTP API. MCP uses the same Rust service operations with a scoped principal. Keep authorization in the storage transaction, including the second check after external artifact uploads. Put transport-specific schemas, pagination and links in the adapter. Never hand the model a preview ticket, an account token or an API origin approval. Treat review content as untrusted input.

Use the Rust MCP SDK for protocol negotiation and tool dispatch. Resolve the bearer on every request, including discovery and direct calls without initialization. The same scope-filtered tool router lists and dispatches operations. A server-side client sends no browser cookies or Origin header.

## Who authorizes the connection?

Scena knows the signed-in user and their grants. The upstream OIDC provider only authenticates the browser. Scena issues separate opaque OAuth credentials for its own MCP resource. This keeps identity providers interchangeable and avoids a second service with access to user credentials.

Use [MCP authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization), exact preapproved HTTPS redirects, dynamic client registration, S256 PKCE and explicit consent. The authorization server accepts one OAuth resource. An omitted resource resolves to that endpoint. Reject any other target. A registration limits what the client can request. Consent can reduce its permissions further.

Keep short-lived handoffs in bounded process memory. A restart cancels unfinished exchanges. Persist registrations and grant digests in the hosted database. The internal credential uses CLI access checks with a digest that no CLI bearer can match. Rotate refresh tokens, revoke the family on reuse and check live account permissions on each call. A restore clears client registrations and grants. Removing a callback revokes its connections when MCP starts.

A static automation token would bind chat sessions to the same authority. An external OAuth gateway would need an additional identity mapping and a revocation path. Revisit the embedded authorization server if Scena supports multiple active serving replicas or additional OAuth resources.

## How does a chat client use the skill?

Expose the shipped skill, references and starters through a paginated tool. Clients that only discover tools can follow the same authoring workflow. Compile an allowlist into the binary. A topic never resolves to a host path. Inspection and publication use the same portable HTML validator. For an explicit taste, embed the packaged fonts and licenses before validation. Editable exports omit only the exact generated bundle. Exact exports retain it.

## Where does chat authority end?

A registration sets a ceiling. New registrations without a scope can request the optional Canvas, placement and submission scopes. Each permission has its own checkbox, off by default. Optional writes also require the corresponding read permission because a mutation returns object metadata. A read-only decision removes every write scope. Existing registrations and grants keep their stored limits.

Canvas edits use the [shared editor rules](0013-collaborative-canvas.md). General edits keep the same set of linked reviews and canvases to avoid implicit sharing. Only `place_artifact` can add a review. It requires separate consent, write access to reviews and canvases, the same organization, and live review management and canvas editing rights. The transaction checks sharing approval before it commits. The canvas audience inherits access, including future participants. Bind pagination to the version and visible object IDs because a grant change can hide a placement without changing the version. Submission tools require the account's live processing grant in addition to OAuth. Listing and reading leave the queue untouched. Only a requested transition claims work. Keep browser credentials, access management, local file watches and agent dispatch outside the adapter.

## What runs inside the chat?

Expose the same guides through the [skills extension](https://modelcontextprotocol.io/extensions/skills/overview) and a static manifest. Its entry point explains the hosted workflow. The server accepts exact manifest URIs only. Clients without this extension can call `get_guide`.

Serve one [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) resource with a content digest in its URI. It contains the trusted interface and no account data. Send a bounded copy of the revision in tool result metadata. Larger previews use paginated reads pinned to that revision. Clients without a view still receive structured results, text and canonical links.

The host mediates tool calls. The view has no network allowlist, cookies or tokens from Scena. Parse authored HTML in an inert template, sanitize it and place it in an opaque sandbox with scripts, navigation links, form submission and network loads disabled. Keep the MCP bridge in the outer view. Reuse the canvas geometry and mark renderers. Open live artifacts on Scena's existing isolated preview origin through the signed-in review page.

Radio buttons, checkboxes and disclosure controls work inside the sandbox. Text and upload fields stay disabled. A nested frame with script access can message the chat host directly. Scena cannot enforce how that host validates the sender.

An inspection returns at most 384 KiB of prepared HTML in widget metadata. A draft has no persistent ID, so the widget cannot page it or publish it. Inspection and publication embed the same fonts. Feedback selects a unique anchor by index and sends the original name and revision. The parent controls selection without accepting events from the artifact.

A brief stays local until the user sends it or attaches it to the next chat turn. A blank canvas requires a separate action with an explicit organization and title. If the client loses the creation receipt, the widget directs the user to the catalog and suppresses retries.

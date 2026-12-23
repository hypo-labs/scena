# ADR 0016 — Remote MCP on authenticated hosts

**Status** Proposed.

A chat client can publish HTML and respond to review feedback without a local checkout. Serve one stateless [Streamable HTTP](https://modelcontextprotocol.io/specification/latest/basic/transports) endpoint on the authenticated app origin. Opt in per deployment. The local launcher, preview host and trusted private server have no connector routes.

## Where operations live

The CLI uses the authenticated HTTP API. MCP uses the same Rust service operations with a scoped principal. Keep authorization in the storage transaction, including the second check after external artifact uploads. Put transport-specific schemas, pagination and links in the adapter. Never hand the model a preview ticket, an account token or an API origin approval. Treat review content as untrusted input.

Use the Rust MCP SDK for protocol negotiation and tool dispatch. Resolve the bearer on every request, including discovery and direct calls without initialization. The same scope-filtered tool router lists and dispatches operations. A server-side client sends no browser cookies or Origin header.

## Who authorizes the connection?

Scena knows the signed-in user and their grants. The upstream OIDC provider only authenticates the browser. Scena issues separate opaque OAuth credentials for its own MCP resource. This keeps identity providers interchangeable and avoids a second service with access to user credentials.

Use [MCP authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization), exact preapproved HTTPS redirects, dynamic client registration, S256 PKCE and explicit consent. The app has one resource. An omitted resource resolves to that endpoint. Reject any other target. A registration limits what the client can request. Consent can reduce its permissions further.

Keep short-lived handoffs in bounded process memory. A restart cancels unfinished exchanges. Persist registrations and grant digests in the hosted database. The internal credential uses CLI access checks with a digest that no CLI bearer can match. Rotate refresh tokens, revoke the family on reuse and check live account permissions on each call. A restore clears client registrations and grants. Removing a callback revokes its connections when MCP starts.

A static automation token would bind chat sessions to the same authority. An external OAuth gateway would need an additional identity mapping and a revocation path. Revisit the embedded authorization server if Scena supports multiple active serving replicas or additional OAuth resources.

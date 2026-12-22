# ADR 0005 — One authority per review

**Status** Accepted

## Context

The local review loop needs to work without a hosted service. Some authors will share a temporary link. A team may want the review to stay online when the author is away.

## Decision

A [canvas](0013-collaborative-canvas.md) has a separate local launcher. Its capability permits agent submissions, receipt lookup and embedded author writes for reviews currently placed on that board. It cannot authorize a standalone review write. A shared canvas grants only the operations allowed by its link role.

The private Home launcher verifies the local listener and delivers a separate
catalog capability in the URL fragment. The tab removes the fragment and keeps
the capability in session storage. On navigation it exchanges that capability
for the existing author key of one review or canvas. The exchange requires
the local origin and a valid Home capability. A resource key cannot perform
this exchange. Shared listeners do not expose the exchange endpoint.
Restarting the local owner invalidates its previous capabilities.

Start with a local instance. The author capability and the verified owner CLI authorize comment and reply writes. The server assigns Author or Agent attribution based on that channel. A same-origin browser reader on loopback can resolve or reopen a thread in a review they can read. A direct Tailscale listener serves one review. Its private author link carries the existing review capability and the listener requires it for every write. For peer review, forward a guest listener through a tunnel. Scope the invite to one review and keep the owner interface private. The author’s machine stays responsible for the state while that review is shared.

In hosted mode, the author explicitly publishes an immutable revision to the server. That instance owns the published revisions and shared threads. The editable artifact stays with the author. Start with one server, SQLite, a dedicated persistent volume, and a separate preview origin. The first hosted release relies on a trusted private network. Team sign-in and permission checks follow.

The authenticated hosted design keeps this review authority and adds
[OIDC and Scena sessions](0010-hosted-oidc-and-sessions.md),
[organization and artifact access](0011-organization-artifact-access.md),
and [public revision approval](0012-hosted-preview-and-publication.md).

CLI browser links carry explicit access metadata for the returned destination.
Local author links use the private launcher. A local HTTP URL remains available
for reading and the existing same-origin thread lifecycle operations. Private
network links include any scoped credential in the fragment. Hosted link
permissions depend on the server and the browser's signed-in account.

When moving a review, transfer its conversation and the revisions that comments reference. The local instance relinquishes the review after it verifies the server's receipt. Later publications add an immutable revision to the same hosted review and preserve its threads.

## Consequences

The same preview and thread operations carry across modes. Access control, a transport that works through proxies, and invite revocation are required before peer sharing. Team hosting adds publication, role checks, export, and backup and restore. A lost response during transfer requires a way to recover the server receipt before the local instance removes the review.

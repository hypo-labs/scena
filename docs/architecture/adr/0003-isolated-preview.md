# ADR 0003 — Isolated browser preview and bridge

**Status** Accepted

## Context

Artifacts can include active JavaScript. Review actions need a trusted surface, and opening a thread must leave the artifact’s state intact. The first review prototype used a synthetic click to reveal a target. Reopening a thread could run the same action as clicking the artifact’s control.

## Decision

The browser renders a revision as a separate HTML document in an iframe with an opaque origin and a restrictive content policy. Rust adds a small bridge to the preview response. The author’s files remain the editable source and the browser can open them standalone.

The bridge measures and highlights targets, captures bounded visible context, and scrolls to matches. Picking and jumping never activate the artifact’s controls. The SPA validates the frame, preview session, and message shape. It owns comment submission and review credentials. Keep artifact network and navigation limits separate from the permission checks on review writes.

In Browse, the bridge reports the native selection's availability and geometry. The shell requests quote evidence only when the reviewer chooses to comment. The bridge checks that the request names the current selection in the current preview document.

## Consequences

The artifact keeps its own layout and interaction in Browse. Scena can offer Inspect without rendering the document inside React. A published application that handles arbitrary uploads needs a dedicated content origin and corresponding access policy.

## Hosted origins

Network reach, storage lifetime and sign-in are independent choices. A local
private link exposes one review while its owner process runs. A private server
keeps the catalog on a dedicated volume. Anyone who can connect has full
access. The private Compose recipe uses two HTTP ports on one private IPv4
address. Browsers assign each port a separate origin. The server checks the
Host authority on both routes and the exact app Origin on browser writes.
The CLI can publish without an Origin header.

Authenticated deployments use two HTTPS hostnames, even on a VPN. A provider
can supply both names if clients trust the certificates and the identity
provider accepts the exact callback. Scena's host-only session and login cookies
use Path=/ and follow the host across paths and ports. A second port cannot
keep those cookies off preview requests. See [cookie scope](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie#cookie_prefixes).

### Conditions for one hostname

A single-host design could fetch the artifact as inert data and render it in
an opaque sandbox. A direct HTML route under the app origin would also serve
top-level navigations. Moving to srcdoc would inherit the parent document's
[content security policy](https://www.w3.org/TR/CSP3/#initialize-document-csp).
The shell blocks inline scripts. Artifacts and the preview bridge use them.

Before changing this boundary, demonstrate that direct requests can only
download inert bytes. Keep the shell policy intact. Verify that preview code
cannot read credentials, access the parent, navigate it or issue authenticated
requests. Exercise public links, expired tickets, revoked access, bridge
messages, reloads and direct navigation in Chromium, Firefox and WebKit.

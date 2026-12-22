# ADR 0003 — Isolated browser preview and bridge

**Status** Accepted

## Context

Artifacts can include active JavaScript. Review actions need a trusted surface, and opening a thread must leave the artifact’s state intact. The first review prototype used a synthetic click to reveal a target. Reopening a thread could run the same action as clicking the artifact’s control.

## Decision

The browser renders a revision as a separate HTML document in an iframe with an opaque origin and a restrictive content policy. Rust adds a small bridge to the preview response. The author’s files remain the editable source and the browser can open them standalone.

The bridge measures and highlights targets, captures bounded visible context, and scrolls to matches. Picking and jumping never activate the artifact’s controls. The SPA validates the frame, preview session, and message shape. It owns comment submission and review credentials. Keep artifact network and navigation limits separate from the permission checks on review writes.

In Browse, the bridge reports the native selection's availability and geometry. The shell requests quote evidence only when the reviewer chooses to comment. The bridge checks that the request names the current selection in the current preview document.

## Optional API connections

A portable artifact can declare exact HTTPS origins with `scena:connect` meta
tags. The declaration requests a permission. The CLI explicitly approves a
subset of these origins for the current artifact revision. Revision changes
invalidate the grant, and publishing or reopening can revoke it. A grant
has its own identity so a revoked and reissued grant cannot reuse an old URL.

Readers enable external access through the trusted standalone review shell.
The shell offers **Connections Off** beside the review toolbar when a grant
exists. Local and private-network readers can remember their consent for the
current browser. Signed-in readers can remember it for their account on that
origin. The shell stores only the review, reader scope, revision, grant ID,
and approved origins in local storage. Invite links use consent for the current
visit. A new grant or revision requires new consent. Turning off connections
reloads the preview and clears the saved choice. Other tabs that used the
saved choice receive the change through the storage event.

The shell loads a preview with a separate proof bound to the artifact,
revision, and grant. Authenticated hosting also binds the grant to the
single-use preview ticket. Guest tickets bind the proof to the scoped
invite. The preview route checks current approval before it changes
`connect-src` from `'none'` to the approved origins. All other content policy
directives and the opaque sandbox stay in effect. Declared API failures leave
the preview interactive so the artifact can display its fallback.

Catalog thumbnails, canvas embeds, and public publication previews use the
offline policy. The browser makes the external requests using regular web
APIs. Scena adds no proxy or credential storage for those requests.

## Optional review colors

A shell that supports review colors advertises `theme: 'v1'` in its hello
message. A preview with `<meta name="scena:theme" content="v1">` in its head
echoes that version in its ready message when the hello includes the
capability and a lifetime port. Older shells and bridges use the original
ready message. The shell reads six computed Margin
colors and sends them over the document's existing lifetime port. Changes
to the root theme attribute or inline style trigger another read. The
preview validates the whole palette before setting its six `--scena-*`
properties. The port ties updates to the document that opted in.

The artifact controls its own CSS and provides fallback values for portable
copies. See [Use the review palette](../../product/artifact-authoring.md#use-the-review-palette).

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

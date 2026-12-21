# RFC 0004 — White-label reviews and canvases

**Status** Proposed implementation and verification plan.

## Context

A studio sends a client a canvas with two checkout designs. The client
should recognize the studio at sign-in and in the editor. Both designs
must keep their original colors. A third card, the studio's cover sheet,
could use the editor's colors if its author asks for them.

[Margin](../adr/0009-margin-review-interface.md) already gives reviewers
Automatic, Light and Dark. In [the app palette](../../../web/src/theme.css),
utility classes refer to semantic `--margin-*` properties. The [site](../../../site/src/theme.css)
has a separate set of `light-dark()` pairs. Shipping a site build for
each customer would miss the Rust sign-in pages and the installed binary.

## What do other tools let the operator change?

| Product | Published behavior | Decision for Scena |
| --- | --- | --- |
| [Frame.io](https://help.frame.io/en/articles/10606574-branding-settings) | Account identity and share templates have separate controls. Shares can carry a logo, colors and header art. | Use existing logo slots and page titles. A banner would reduce the review area. |
| [Miro](https://help.miro.com/hc/en-us/articles/13061918433426-Brand-center) | A brand center supplies palettes, typography and logos for board content. | Let authors choose when their HTML uses the palette. Preserve saved drawings and board backgrounds. |
| [tldraw](https://tldraw.dev/sdk-features/themes) | Light and dark palettes include shape and UI colors. Export backgrounds can diverge from the editor. | Keep drawing and export values under the board's control. Test both modes against the same document. |
| [Auth0](https://auth0.com/blog/multi-tenant-saas-apps-with-auth0-organizations-part-one/) | Organization context can select login branding. [Button labels can disappear](https://support.auth0.com/center/s/article/Organization-form-button-text-is-unreadable) when colors conflict. | Scena learns resource ownership after authorization. Keep login instance-wide and validate color pairs together. |

## How does an operator try it?

Set `SCENA_BRAND_FILE` to an absolute path on the serving process. Mount the
file and any local marks read-only in a container. Start with one JSON file.

```json
{
  "version": 1,
  "default": {
    "name": "North Studio",
    "light": { "action": "#164778", "onAction": "#ffffff" },
    "dark": { "action": "#a4d6ff", "onAction": "#102135" }
  }
}
```

Run `scena brand check ./brand.json` before restarting. Use a fresh local
profile and the same file to preview a real review and canvas. An existing
owner retains its startup settings. Remove the variable and restart to
restore Scena. No setting should require a web rebuild or database change.

Read bounded input once at startup. Reject unknown fields, unsupported
versions, empty or overlong names, control characters, malformed colors
and unreadable marks. Identify the field in errors. Accept local, size-
and dimension-limited PNGs. Decode and re-encode them before delivery.
Use a compact monogram when a custom name has no mark. Keep names as
escaped text. Never accept HTML, CSS, fonts, SVG or network URLs.

## How does the shell apply a brand?

Rust supplies only the public instance values in escaped, inert shell
metadata. Keep the existing app and preview content security policies.
Apply fixed property names before React mounts. Use the same identity
in Rust access pages, browser titles, favicon, catalog, review and canvas
navigation. Keep the issuer's own pages and provider labels intact.

Map each mode's six-digit sRGB action pair to primary and accent roles.
Derive hover and pressed states toward the contrasting end of the scale.
Check [text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum)
at 4.5:1 and control contrast against adjacent surfaces at 3:1.
Keep focus, Inspect, error and presence cues distinct. Preserve the
26 × 22 symbol slot, font metrics, touch targets, keyboard order, drawer
breakpoints and motion. Test long names at phone widths. With no file,
keep the current markup and palette wherever possible.

A stylesheet upload could change hit areas or hide the destination of a
submission. A separate binary per customer complicates upgrades. A small
token set lets the operator use the same release and keeps those controls
in Scena. Protocol names, CLI commands, file formats, the optional Scena
export watermark and the public site stay unchanged.

## Which organization owns the colors?

Local owners, scoped listeners and trusted servers use the instance brand.
Authenticated operators can add an `organizations` object keyed by stable
Scena organization ID. Each entry is a complete brand. Use the instance
default when an entry is absent. Keep the map on the server.

For an authorized standalone review, use its owning organization. For a
canvas, use the board's organization throughout the editor and presentation.
A placement never selects the outer brand. Resolve ownership with the same
authorized read that returns the resource, including direct grants.
[OIDC](../adr/0010-hosted-oidc-and-sessions.md) identifies a user who may
belong to several organizations. Email domains, URL hints and membership
order cannot select a brand. Keep login, mixed catalogs, denied requests,
anonymous publications and access requests on the instance default.

Return only the selected public values with private, noncacheable reads.
Clear overrides on navigation, logout and access loss. Ignore late responses
from previous resources. Never persist tenant branding in browser storage.
Follow [the access policy](../adr/0011-organization-artifact-access.md).

## How does a cover sheet opt in?

```html
<meta name="scena:theme" content="v1">
<style>
  button {
    background: var(--scena-action, #164778);
    color: var(--scena-on-action, white);
  }
</style>
```

[Custom properties](https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Cascading_variables/Using_custom_properties)
inherit within a document. Keep the [opaque iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe)
and [hosted ticket checks](../adr/0012-hosted-preview-and-publication.md).
Use the existing document handshake and send updates only to opted-in
live previews. Expose six resolved colors for action, on-action, paper,
text, panel and border. Validate the version, keys and values on receipt.
Set only the corresponding `--scena-*` properties. Treat every color as
public. Send no name, mark, organization ID, credentials or comment data.

Leave color scheme, selectors and layout to the author. A mode change
must preserve the frame, input, scroll and selection. A missing marker,
unknown version, offline copy or preview without a bridge keeps authored
fallbacks. Never rewrite saved HTML or grant new network access. Live
captures of opted-in content can differ by mode. Use fixed authored
colors for pixel comparisons.

## Delivery and acceptance

| Forge | Change | Evidence |
| --- | --- | --- |
| 1 | File validation, CLI, instance identity and shell tokens across serving modes | Reject unsafe files and unreadable colors. Compare default and branded desktop and phone views, including login and canvas. Verify CSP and restart behavior. |
| 2 | Opt-in preview bridge, portable example and author guide | Exercise two adjacent cards, standalone review and presentation. Switch modes, check live state, stale documents, fallback colors and unchanged source bytes. |
| 3 | Organization selection on authenticated reads and operator guide | Exercise two organizations, an external grant, mixed placements, denial, logout and revocation. Inspect responses for unrelated brand data. |

Run the [development checks](../../misc/howto-develop-and-test.md) on each
head. Keep the server and web bundle together on rollback. An older binary
can ignore the file and show Scena branding, so check the login page before
reopening a rolled-back deployment.

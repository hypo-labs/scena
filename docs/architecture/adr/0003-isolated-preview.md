# ADR 0003 — Portable HTML and isolated preview

**Status** Accepted.

Artifacts are executable documents that authors can keep, copy, edit, and run outside Scena. Accept self-contained HTML with embedded assets and ordinary browser JavaScript. The review state lives separately from the source.

Render each revision in an opaque-origin, sandboxed document with a restrictive content security policy. Inject the preview bridge into the served response and preserve the original bytes. The app validates the document, frame, generation, and message shape. The bridge measures or captures selection context and can propose actions. Picking or revealing a target never activates the artifact's controls. The app owns credentials, permissions, and confirmed writes.

Keep app and preview origins distinct on hosted servers. Authenticated hosting uses two HTTPS hostnames so app cookies remain on the app host. A preview ticket grants one short-lived read of an exact revision. Recheck its session or publication at redemption and keep tickets out of logs and caches. Direct preview navigation retains the sandbox policy.

Artifacts run offline by default. A declared HTTPS API origin needs explicit author approval for the current revision and reader consent in a standalone review. Bind approval to a revocable grant and revision. Scena supplies no API credentials or proxy. Authors use browser requests with credentials omitted. Canvas, catalog, and public previews remain offline. Form submissions and presentation navigation use the same bridge boundary: the shell validates the proposal and applies its own authorization or graph rules.

Before allowing a single hosted origin, prove that direct requests can only return inert artifact bytes and that sandboxed content cannot gain access to app credentials, parent navigation, or authenticated writes.

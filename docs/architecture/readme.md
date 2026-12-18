# Scena architecture

Scena is a Rust application that serves a browser review UI and previews ordinary HTML. The author’s coding agent edits the artifact in a repository or a temporary folder. The same application runs locally, shares one review through a tunnel, or serves published reviews on a team instance.

```text
Author and agent
  | edits index.html      | opens review or reads a thread
  v                       v
Workspace ------------> Rust review service <----> SQLite or hosted PostgreSQL
            file watch       |                       threads and replies
                             |
                   +---------+----------+
                   |                    |
              React review UI     sandboxed preview
                   |                    |
                   +---- message bridge-+
```

## Stack

| Part | Choice | Why |
| --- | --- | --- |
| CLI | Clap and Serde | One binary can expose commands such as `scena open` and `scena threads show --json`. The skill can use stable JSON responses. |
| HTTP server | Axum and Tokio | Serve the SPA, preview, JSON API, and revision events in one process. The CLI and browser use the same review operations. |
| Review UI | React, TypeScript, Vite, and CSS | The SPA owns navigation, the composer, and review state. Vite builds static assets for the Rust release to serve. |
| Persistence | SQLx | SQLite serves local profiles and hosted volumes. A hosted instance can use [PostgreSQL](adr/0014-hosted-postgresql.md) for durable review state. Hosted HTML and PNG bytes can also live in an [external artifact store](adr/0015-hosted-artifact-storage.md). |
| Changes | Notify, a short debounce, and SSE | Watch the directory to catch file replacement on save. Tell open reviews about the new revision and let them fetch the current state. |
| Preview response | HTML rewriting with `lol_html` | Add the browser bridge to the response while preserving the original artifact bytes on disk. |

The local artifact is one self-contained `index.html` with CSS and optional JavaScript. The runtime contract is web output. Authoring tools can produce that output as long as the result runs on its own. [Authoring contract](../product/artifact-authoring.md)

## Collaborative canvases

A board places multiple reviews on the same surface. The database holds the layout, annotations and canvas discussions. Each preview retains its own revision and isolation boundary. The CLI can capture the composed region, including freehand marks. See [ADR 0013](adr/0013-collaborative-canvas.md) and the [canvas guide](../misc/howto-canvas.md).

The presentation player uses the board's existing artifact placements and directed connections. It keeps navigation history and visited preview documents in a temporary browser session. The canvas stays mounted. Each presentation preview uses the board's existing review reads and authorization path and has its own sandboxed document. The bridge may propose navigation from the current presentation document. The shell resolves that proposal against the active artifact's outgoing connections. See the [presentation research](../product/canvas-presentation-benchmark.md) and [authoring guide](../misc/howto-canvas.md#present-connected-artifacts).

## Preview and revision

Rust serves the accepted revision at a preview URL. The SPA loads it in an iframe with scripts allowed and an opaque origin. The response also applies a restrictive content policy, including the sandbox on direct navigation. The browser renders the page and executes its JavaScript in that document.

The bridge runs inside the preview and sends selection and focus messages. It can measure visible targets for pins without scrolling the artifact. The SPA checks the frame, preview generation, document, and message shape. It draws pins, owns the composer, and performs authenticated API calls after the user acts. Treat everything the artifact sends as display or selection data. Keep review credentials and comment bodies in the outer app.

The file watcher reads a new snapshot and compares its bytes with the current revision. SSE signals a change. The SPA refreshes state on connect or reconnect, and reloads the iframe when the artifact revision changes. It keeps the composer and its draft mounted. A conditional HTTP read can refresh the same state when a proxy or tunnel cannot carry SSE.

## Comment anchors

An artifact ID identifies the editable artifact or published artifact record. A review ID identifies the conversation about it. A revision identifies the accepted bytes. The local app keeps a registry that can reopen the same review after a restart. A copied HTML file can open as a new artifact with its own review.

Store the original target with the thread so we can always show what the reviewer saw. A target has a review ID, artifact ID, observed revision, kind, short label or quote, and a source hint where available. Its selector evidence depends on the kind.

| Kind | Evidence to capture |
| --- | --- |
| Element with an authored anchor | The stable anchor ID and a bounded context snapshot. Scope the ID to the artifact. Require uniqueness. Preserve the ID for the same target through edits, and retire it when that target goes away. |
| Element picked in Inspect | A DOM locator plus corroborating evidence such as the role, name, text, or containing section. Use the locator as a hint across revisions. |
| Text range | The selected quote, nearby prefix and suffix, and the containing element or section. Positions can speed up a lookup within a known revision. |

Resolve against the new revision when the preview reloads. A unique authored ID is the strongest hint, backed by the rule that authors and agents keep its meaning. For generic elements and text, only attach to a unique, supported match. Duplicate matches or conflicting context leave the thread visible with its original target and a status that asks for review. A target hidden by current interactive state can remain available when the user opens that part of the artifact. A missing target keeps its thread and context. The local release supports generic target matching and text ranges. [Inspect UX](../product/review-ui.md) · [W3C selectors](https://www.w3.org/TR/annotation-model/#selectors)

When a new anchored comment arrives from an older preview revision, keep the draft and ask the author to select the target in the current version. A reply belongs to the existing thread. The service saves it in append order, advances the review version, and lets a retry of the same attempt recover the accepted reply. For agent lookup, return the original comment and replies as quoted content alongside the target, revision, current target status, and source context. A runtime element can have useful visible context even when we have no precise source location.

The service assigns message attribution from the write channel and credential. Local and trusted-network CLI comments and replies show **Agent** with a robot icon. On an authenticated server, posts from the CLI agent routes or an automation credential show the account name in the agent label, such as **Marcos’s agent**. The local browser lifecycle route also accepts a reader request from the exact review origin. [Review authority](adr/0005-deployment-modes.md)

<a id="local-form-submissions"></a>

## Form submissions

An authorized standalone review read advertises submission access. The
shell enables `window.scena.submit` in that preview's handshake.
The artifact can propose a form ID and values. The shell checks the active
document, Browse mode, user activation, source, and input limits. It shows
the destination and values before the author confirms. A new document
discards an unconfirmed proposal. The shell saves the confirmed request in
session storage before posting. A retry uses the same review, producer
identity, revision, values, and attempt UUID. Only the originating
document's message port receives the status and, on success, the submission
UUID. The shell keeps the full reference and review credential.

The local author shell uses the review credential and exact origin. A
Tailnet submission link uses its own review-scoped grant. The grant expires
when the owner service stops and cannot transfer to a new listener. Both
send to the local profile, where the profile owner reads and claims responses.

The authenticated hosted shell uses its browser session and CSRF check.
Review managers grant `submit` and `process` independently to accounts.
The CLI checks the signed-in processor's grant. On a trusted private
server, the server operator issues expiring, revocable submission links
and processor tokens. The browser keeps submission credentials in the
review shell.

The host checks the attempt, accepted revision, and queue capacity during
one write transaction. Local queues use SQLite. Hosted queues use SQLite
or PostgreSQL. Watches read the database and wake after a new commit.
A processor claims a queued item before working on it and then records
success or failure. Public and guest links and canvas previews use the
artifact's copyable fallback.
[Submission API and recovery](../misc/howto-local-review.md#receive-form-submissions-from-a-local-review)

## Deployment

| Mode | What runs | Where the review lives |
| --- | --- | --- |
| **Local** | The author starts Scena on their computer and opens the review in a browser. File saves drive preview updates. | Editable files in the workspace. Threads and review metadata in local app data. |
| **Peer link** | The same process adds a guest listener for a specific review. A tunnel forwards that listener. A revocable invite grants view and comment access while the author’s instance runs. The owner session and CLI stay on the private interface. | The author’s machine remains responsible for the review and its comments. |
| **Team instance** | One server keeps published reviews available when the author is offline. Trusted-network hosting grants access through network reachability. Authenticated hosting adds OIDC and roles. | The author keeps the editable source. The server stores shared review state on a SQLite volume or in [external PostgreSQL](../misc/howto-postgres.md). Published bytes use the [configured artifact store](../misc/howto-artifact-storage.md). |

One server owns the state of each review. The same preview, revision, and thread operations carry across modes. Hosted mode serves executable HTML from a dedicated preview origin.

[Trusted-network hosting](../misc/howto-hosted-review.md) · [Authenticated hosting](../misc/howto-authenticated-hosting.md)

## Verification

The development guide covers local and Tailscale reviews. The hosted fixture uses two accounts to check login, migration, and access on a separate instance.

[Development and QA](../misc/howto-develop-and-test.md) · [Hosted login QA](../misc/howto-test-hosted-login.md)

See the [architecture decisions](adr/readme.md) and the [local review guide](../misc/howto-local-review.md).

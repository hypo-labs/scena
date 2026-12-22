# Scena architecture

Scena is a Rust application with a React review interface. The CLI and browser use the same service operations. Local reviews watch a workspace file and keep their state in a private profile. Hosted instances serve published artifacts and shared canvases.

```text
Author / agent ------------> CLI and review service
  | edits HTML                    |              |
  v                               v              v
Workspace ---- file watch ---> HTTP API      SQLite or PostgreSQL
                                  |              |
                             React shell     optional byte store
                                  |
                             isolated HTML preview
```

The binary serves the compiled Vite assets and adds the bridge to accepted HTML revisions. The browser handles selection, presentation, and rendering. Server operations own writes, permissions, revision identity, and durable feedback. SSE signals changes and clients refresh their authorized state after reconnecting.

## Local Home access

The private Home launcher verifies the local listener and delivers a separate
catalog capability in the URL fragment. The tab removes the fragment and validates
the key with the local service before saving it in local storage. Tabs in the
same browser profile and origin reuse the key. Home validates it on each load.
Review and canvas pages exchange it for a resource key in session storage.
Direct resource links never grant Home access. The exchange requires
the local origin and a valid Home capability. A resource key cannot perform
this exchange. Shared listeners do not expose the exchange endpoint.
Restarting the local owner invalidates its previous capabilities.

## Local display names and tours

Opening a second review on the same phone can change the listener port.
Scena keeps the display name, an explicit **Skip**, and separate review and
canvas tour flags in the private profile. Each browser gets its own record.
The first invitation marks that tour as seen. Reviewers can still change
their name or replay a tour.

The local listener uses `local-preferences.json`. Writable peer reviews use
`peer-preferences.json`, even when the review key also opens a private launcher.
Each file retains up to 128 browser records. A host-only HttpOnly cookie
selects a record across ports for one year after the last visit. Changing
hostnames or clearing cookies starts a new record.

Each request requires the listener's exact origin and a valid resource key.
The cookie grants no review, canvas or Home access. Read-only peers, shared
canvases, guest invites and hosted instances keep their existing browser storage.

## Retrying catalog writes

Home assigns a UUID to each new canvas or HTML import. If the response
never arrives, Retry sends the same input and UUID. The tab keeps that
input in memory until the user leaves the page, dismisses the attempt or
receives confirmation.

The store records the operation, actor, attempt ID, input digest and resource
ID in the same transaction as the creation. A retry checks current access
and returns the current resource. It preserves later edits and connection
settings. Deleting a resource keeps the receipt so a retry cannot recreate
it. A different input with the same attempt ID fails. Clients that omit the
ID create a new resource on each request.

## Implementation boundaries

| Area | Source |
| --- | --- |
| CLI and review setup | [src/main.rs](../../src/main.rs), [src/start.rs](../../src/start.rs) |
| HTTP, preview, and hosted access | [src/service/](../../src/service/) |
| Review and canvas persistence | [src/store/](../../src/store/), [src/store.rs](../../src/store.rs) |
| Browser UI | [web/src/](../../web/src/) |
| Desktop app | [app/](../../app/) |
| Artifact bridge | [src/preview-bridge.html](../../src/preview-bridge.html), [web/src/preview/](../../web/src/preview/) |
| Deployment and packaging | [deploy/](../../deploy/), [packaging/](../../packaging/) |

## Deployment modes

| Mode | Review authority |
| --- | --- |
| Local | The profile on the author's machine holds review and canvas state. |
| Peer link | A scoped listener grants access to the same local review or canvas while its owner runs. |
| Hosted | One server holds published revisions, permissions, and discussion. SQLite or PostgreSQL stores metadata. SQLite, PostgreSQL, filesystem, or S3 stores artifact bytes according to configuration. |

The local owner CLI and the private Home launcher can create, rename, and delete catalog items. Browser requests also require the owner's exact origin. A private canvas launcher can rename or delete its own canvas. Review keys and peer links grant no catalog management rights. Restarting the owner invalidates the browser keys.

The app and preview have distinct origins on hosted servers. Trusted-network hosting grants access through reachability. Authenticated hosting uses OIDC and resource grants.

The [architecture decision records](adr/readme.md) define the contracts for isolation, identity, delivery, access, collaboration, and storage. See [development and QA](../misc/howto-develop-and-test.md) for verification and the [public docs](https://scena.hypolabs.co/docs/) for user workflows.

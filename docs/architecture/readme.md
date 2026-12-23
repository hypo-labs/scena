# Scena architecture

Scena is a Rust application with a React review interface. The CLI and browser use the same service operations. Local reviews watch a workspace file and keep their state in a private profile. Hosted instances serve published artifacts and shared canvases.
An optional [MCP endpoint](adr/0016-hosted-mcp.md) shares authenticated review operations with the CLI and browser.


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

## Implementation boundaries

| Area | Source |
| --- | --- |
| CLI and review setup | [src/main.rs](../../src/main.rs), [src/start.rs](../../src/start.rs) |
| HTTP, preview, and hosted access | [src/service/](../../src/service/) |
| Review and canvas persistence | [src/store/](../../src/store/), [src/store.rs](../../src/store.rs) |
| Browser UI | [web/src/](../../web/src/) |
| Artifact bridge | [src/preview-bridge.html](../../src/preview-bridge.html), [web/src/preview/](../../web/src/preview/) |
| Deployment and packaging | [deploy/](../../deploy/), [packaging/](../../packaging/) |

## Deployment modes

| Mode | Review authority |
| --- | --- |
| Local | The profile on the author's machine holds review and canvas state. |
| Peer link | A scoped listener grants access to the same local review or board while its owner runs. |
| Hosted | One server holds published revisions, permissions, and discussion. SQLite or PostgreSQL stores metadata. SQLite, PostgreSQL, filesystem, or S3 stores artifact bytes according to configuration. |

The local owner CLI and the private Home launcher can create, rename, and delete catalog items. Browser requests also require the owner's exact origin. A private canvas launcher can rename or delete its own canvas. Review keys and peer links grant no catalog management rights. Restarting the owner invalidates the browser keys.

The app and preview have distinct origins on hosted servers. Trusted-network hosting grants access through reachability. Authenticated hosting uses OIDC and resource grants.

The [architecture decision records](adr/readme.md) define the contracts for isolation, identity, delivery, access, collaboration, and storage. See [development and QA](../misc/howto-develop-and-test.md) for verification and the [public docs](https://scena.hypolabs.co/docs/) for user workflows.

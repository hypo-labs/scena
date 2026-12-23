# Architecture

Scena keeps your HTML separate from the review. You can open the file in a browser without Scena.

## Local reviews

Your editor or agent saves the file. Scena watches for changes, refreshes the preview, and stores threads in the [local profile](/docs/profiles/).

<!-- loop -->

## Published reviews

[Publishing](/docs/publishing/) sends a copy to the server. Publish again with the same review ID to keep the URL and conversation. Local threads stay on your machine unless you [transfer the review](/docs/publishing/#transfer-a-local-review-with-its-history).

<!-- hosted -->

The app handles access and comments. A sandboxed frame loads the artifact from a separate origin. Both hostnames route to one Scena process. The server stores review state, accounts, and threads in SQLite on a persistent volume or in PostgreSQL. By default, the database also holds HTML and PNGs. You can move new artifact bytes to a persistent filesystem or an S3-compatible store. Run one replica. See [hosting configuration](/docs/configuration/#hosted-service-and-client) for storage options and [Deploy Scena](/docs/deploy/) for proxy requirements.

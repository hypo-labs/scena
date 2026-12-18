# Portable HTML

A portable artifact opens directly in a browser, even when Scena is stopped and the network is offline. It can travel as an attachment, a downloaded file, or a file in Git.

## Bundle dependencies into the page

Use one UTF-8 HTML file up to 5 MiB. You can pass the file itself or a directory containing `index.html`.

- Put CSS in `<style>` and JavaScript in an inline `<script>`.
- Use inline SVG or data URLs for images and other media. Embed fonts in CSS or use system fonts.
- Replace external scripts, CSS imports, and remote assets with embedded content. You can [request access to an HTTPS API](/docs/artifacts/#fetch-live-data-from-an-api) for optional live data. The artifact should still work offline.
- Use fragment links such as `#summary` within the page. Keep the content of nested frames in the same document.

Scena validates the HTML when it opens or publishes the file. The preview runs in a sandbox. See [architecture](/docs/architecture/) for how Scena serves the preview.

## Test the file you plan to send

1. Copy the final HTML into an empty directory outside the authoring project.
2. Open the copied file directly in your browser with network access disabled.
3. Check the layout, media, and main interaction. Try any input or reset controls.

The HTML carries the artifact. Threads and replies live in the [local profile](/docs/profiles/) or on the [hosted server](/docs/publishing/). Share a [review link](/docs/sharing/) when the recipient needs the conversation.

# Connect a chat app to Scena

Ask your assistant to publish a standalone HTML draft and return the review link. Open it in Scena, leave comments and ask the assistant to revise the same artifact. The assistant can read the current HTML and feedback even if you started the draft in the CLI.

## Connect your account

You need an [authenticated instance](/docs/authenticated-hosting/) with MCP enabled. Use the app hostname. In these examples the connector URL is `https://reviews.example.org/mcp`.

1. Add a remote MCP connector in your chat app. Use Streamable HTTP, OAuth and automatic client registration (DCR).
2. Sign in to Scena. Check the client and account shown on the consent page. Choose **Allow read only** to inspect reviews or **Allow access** to publish and comment when requested.
3. Select the connector in a conversation. Start with “List my Scena organizations and reviews.” Then try the draft below.

> Create a standalone HTML comparison of the two rollout plans in this chat. Publish it in the Design organization on Scena. Give me the review link.

After the review, ask “Read the comments and the current HTML. Show me the changes you propose before updating this review.” A revision keeps the review link. Publishing a review doesn't make it public.

| Client | How to connect |
| --- | --- |
| [Claude Desktop or web](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) | Add a custom connector. Choose OAuth and **Automatic registration (DCR)**. You can do this without Claude Code. |
| [ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) | Open [Plugins](https://chatgpt.com/plugins), add a custom MCP server and choose OAuth with dynamic registration. Install the plugin. Some workspaces show this under Apps in developer mode. Your workspace policy and plan determine which tools you can use. |
| [Gemini Apps](https://support.google.com/gemini/answer/17209137?hl=en) | Check account and region eligibility first. Ask your operator to allow the exact [Google redirect URI](https://developers.google.com/connected-apps/mcp/oauth) for your connection. |

These are remote connections. The provider must be able to reach your HTTPS endpoint. Your chat provider receives any content its tools read. Treat text in HTML and comments as data. Check edits before approving them.

Open `https://reviews.example.org/auth/mcp` to review connections. **Disconnect** revokes access and renewal for that connection. Signing out of Scena leaves approved connections active.

## Enable MCP on the server

MCP is off by default. Local profiles and trusted private hosts don't serve it. For the authenticated Compose recipe, add `SCENA_MCP=1` to the deployment's `.env` and recreate the Scena service with your existing Compose files. For other deployments, set the variable in the server container or process.

If your Compose file predates the MCP settings, pass the variables to the service explicitly.

```yaml
services:
  scena:
    environment:
      SCENA_MCP: "1"
```

Scena accepts these callbacks by default.

- `https://claude.ai/api/mcp/auth_callback`
- `https://chatgpt.com/connector_platform_oauth_redirect`

Set `SCENA_MCP_REDIRECT_URIS` to a comma-separated list of exact HTTPS callbacks to replace both defaults. Include each default you still need. For a client-specific ChatGPT callback, copy the [URI shown in the app configuration](https://developers.openai.com/plugins/build/auth). Reject untrusted clients. Scena accepts no wildcard, query string or fragment.

Removing a callback revokes existing connections for that URL on the next MCP startup. Scena can discard unused registrations after 24 hours. If you wait a day before the first sign-in and see an invalid client error, remove the connector and add it again.

Keep the app and preview origins separate. Forward `Host`, `Authorization` and `WWW-Authenticate` through the reverse proxy. Disable caching, browser challenges and request body logging on MCP and OAuth routes. Keep the login and consent pages behind HTTPS. Browser cookies cannot authenticate tool calls.

```sh
curl -i https://reviews.example.org/mcp
curl -fsS https://reviews.example.org/.well-known/oauth-protected-resource/mcp
curl -fsS https://reviews.example.org/.well-known/oauth-authorization-server
```

The first request returns `401` with a Bearer challenge. Both discovery requests return JSON. A `404` usually means the running service lacks the setting or you're using the preview hostname. An authenticated GET can return `405`. Send MCP messages with POST.

## Work from chat

Ask the assistant to read the Scena guide and choose a starter for a document or interactive page. For a specific style, name one of `paper`, `folio`, `index`, `signal` or `punch`. The assistant applies the design guidance. Scena embeds fonts and licenses on request.

> Read the interactive starter and the Paper guide. Draft a cost calculator. Check the HTML and show me the requested API origins before publishing.

For revisions, ask the assistant to read the editable HTML and update the same review. Editable mode omits font bundles that Scena generated. Keep manually embedded fonts in place. Open the review link to check the result. HTML validation doesn't run scripts or test the layout.

## Open Scena in the conversation

Ask “Open Scena” to launch the app without listing your work. Clients that support [MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) can display Scena inside the conversation. Other clients return the same data and links. Each client decides when to show the app and whether you can call tools from it.

- **Create** — Choose a format, describe your idea and optionally pick a taste. Review the prompt before you send it. Some clients let you attach it to your next message. Otherwise, select the prompt and paste it into chat.
- **Drafts** — Ask the assistant to run `inspect_html`. Scena validates the draft without saving it. Supported clients show a preview for drafts up to 384 KiB, including embedded fonts. Ask the assistant to publish when you're ready.
- **Reviews** — Open Feedback and step through named anchors to highlight a comment target. You can also reply to a thread. Open the review in Scena to select text or a region anywhere on the page.
- **Canvas** — Choose **Canvas** and **Blank canvas** to create a private canvas in an organization. You can also plan a canvas in chat. Drag a note, resize a shape, draw, pinch to zoom or open a linked review. Media and nested documents appear as cards.
- **Skills** — Clients with [MCP Skills](https://modelcontextprotocol.io/extensions/skills/overview) can load `skill://scena/SKILL.md`. Ask a tool-only client to use `get_guide` with the topic `skill` for the same instructions.

Radio buttons, checkboxes, expandable sections and CSS animations work inside the preview. Scripts, external media and form submissions stay off. Choose **Open in Scena** on a published review to run JavaScript.

> Use Scena's starter-inline guide to compare two train fares. Show a Paper draft here. Wait for me to review it before publishing.

> Create a private canvas called Release plan. Publish a one-page summary in the same organization using Paper. Place it on the canvas. Show me the result.

Placing an artifact shares the whole review with current and future canvas participants. Viewers can read it. Commenters and editors can also comment. Only enable this permission if you want your assistant to share reviews this way.

## Tools and permissions

| Scope | Tools |
| --- | --- |
| `scena:read` | `get_guide`, `inspect_html`, `open_scena`, `list_organizations`, `list_reviews`, `show_review`, `read_html`, `read_feedback` |
| `scena:write` with read access | `publish`, `comment`, `reply` |
| `scena:canvas:read` | `list_canvases`, `read_canvas`, `list_canvas_requests`, `read_canvas_request` |
| `scena:canvas:write` | `create_canvas`, `edit_canvas`, `comment_canvas`, `update_canvas_request` |
| `scena:placements:write` with review and canvas write access | `place_artifact` |
| `scena:submissions:read` | `list_submissions`, `read_submission` |
| `scena:submissions:write` | `advance_submission` |
| `offline_access` | Refresh the connection for up to 30 days. Access tokens last at most one hour. |

The server checks your current organization and review permissions on every call. Read-only connections hide write tools and reject direct calls to them. MCP cannot edit individual grants, enable external API origins or create public links. Use the [CLI](/docs/publishing/) for workflows that require those controls.

Select optional permissions on the consent page. To edit canvases or process forms, select both read and write for that feature. **Allow read only** drops every write permission. Existing connections keep their permissions. If the checkboxes don't appear, check which scopes the app requests. An app registered before these scopes existed needs a new registration. Refresh its tool list after an upgrade. If the client still shows the old tools or permissions, remove the custom connector and register it again.

- **Canvas** — Read the current version before editing. To place an artifact, you must manage access to its review and edit the destination canvas. Both must belong to the same organization. Open Scena to place a nested canvas or remove the last placement of a linked item.
- **Forms** — You also need a processing grant for that review. Listing responses shows status and sequence. Reading one sends its values to your chat provider. Start a queued response before processing it. Mark it complete or failed when you're done.

## What needs a local agent?

Use a local agent for workspace files, local reviews, desktop settings, tunnels, updates and continuous listeners. Reading feedback in chat leaves local delivery acknowledgments alone. Use a browser for live presence, visual checks and access decisions. Manage organizations, credentials and server maintenance outside the chat connection.

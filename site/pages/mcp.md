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
| [ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt) | Create an app in developer mode. Choose OAuth and dynamic registration. Your workspace policy and plan determine which tools you can use. |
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

## Tools and permissions

| Scope | Tools |
| --- | --- |
| `scena:read` | `list_organizations`, `list_reviews`, `read_html`, `read_feedback` |
| `scena:write` with read access | `publish`, `comment`, `reply` |
| `offline_access` | Refresh the connection for up to 30 days. Access tokens last at most one hour. |

The server checks your current organization and review permissions on every call. Read-only connections hide write tools and reject direct calls to them. MCP cannot manage access, enable external API origins or create public links. Use the [CLI](/docs/publishing/) for workflows that require those controls.

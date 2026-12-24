import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

const hostUrl = 'https://mcp-host.test/'
const appUrl = 'https://mcp-app.test/mcp-app.html'
interface RpcMessage {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: {
    name?: string
    arguments?: Record<string, unknown>
    [key: string]: unknown
  }
  type?: string
}

interface ToolResponse {
  name: string
  arguments?: Record<string, unknown>
  structuredContent: Record<string, unknown>
}

// Serve the built application in a separate origin, as an MCP Apps host does.
// The test host only implements the messages used by the application.
export async function openApp(
  page: Page,
  tool: string,
  structuredContent: Record<string, unknown>,
  responses: ToolResponse[] = [],
  meta?: Record<string, unknown>,
  options: { messagesEnabled?: boolean, autoSize?: boolean, contextEnabled?: boolean, rejectContext?: boolean, rejectMessage?: boolean } = {},
) {
  const blockedRequests: string[] = []
  const appHtml = await readFile(new URL('../dist/mcp-app.html', import.meta.url), 'utf8')
  await page.context().route('**/*', async (route) => {
    const url = route.request().url()
    if (url === hostUrl) {
      await route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"></head><body style="margin:0"></body></html>',
      })
    } else if (url === appUrl) {
      await route.fulfill({ contentType: 'text/html', body: appHtml })
    } else {
      blockedRequests.push(url)
      await route.abort()
    }
  })
  await page.goto(hostUrl)
  await page.evaluate(({ appUrl, tool, structuredContent, responses, meta, options }) => {
    const messages: RpcMessage[] = []
    Object.assign(window, { mcpMessages: messages })
    const frame = document.createElement('iframe')
    frame.title = 'Scena MCP App'
    frame.style.cssText = 'display:block;width:100vw;height:100vh;border:0'
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
    function toolResult(content: Record<string, unknown>) {
      return {
        content: [{ type: 'text', text: JSON.stringify(content) }],
        structuredContent: content,
      }
    }
    function send(message: Record<string, unknown>) {
      frame.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*')
    }
    window.addEventListener('message', (event: MessageEvent<RpcMessage>) => {
      messages.push(event.data)
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== '2.0') return
      const { method, id, params } = event.data
      if (method === 'ui/initialize') {
        send({ id, result: {
          protocolVersion: '2026-01-26',
          hostInfo: { name: 'Scena QA host', version: '1.0.0' },
          hostCapabilities: { serverTools: {}, openLinks: {}, ...options.contextEnabled && { updateModelContext: { text: {} } }, ...options.messagesEnabled && { message: { text: {} } } },
          hostContext: {
            toolInfo: { tool: { name: tool, inputSchema: { type: 'object' } } },
            theme: 'light',
            displayMode: 'inline',
            availableDisplayModes: ['inline', 'fullscreen'],
            containerDimensions: options.autoSize ? undefined : { width: window.innerWidth, height: window.innerHeight },
          },
        } })
      } else if (method === 'ui/notifications/initialized') {
        send({ method: 'ui/notifications/tool-input', params: { arguments: {} } })
        send({ method: 'ui/notifications/tool-result', params: { ...toolResult(structuredContent), _meta: meta } })
      } else if (method === 'tools/call') {
        const index = responses.findIndex((candidate) =>
          candidate.name === params?.name && Object.entries(candidate.arguments ?? {}).every(
            ([key, value]) => params.arguments?.[key] === value,
          ),
        )
        const response = index >= 0 ? responses.splice(index, 1)[0] : undefined
        if (response) {
          send({ id, result: toolResult(response.structuredContent) })
        } else {
          send({ id, error: { code: -32602, message: 'Unexpected fixture tool call' } })
        }
      } else if (method === 'ui/request-display-mode') {
        send({ id, result: { mode: params?.mode } })
      } else if ((method === 'ui/message' && options.rejectMessage) ||
        (method === 'ui/update-model-context' && options.rejectContext)) {
        send({ id, error: { code: -32603, message: 'Host declined' } })
      } else if (id !== undefined) {
        send({ id, result: {} })
      }
    })
    frame.src = appUrl
    document.body.append(frame)
  }, { appUrl, tool, structuredContent, responses, meta, options })
  await expect.poll(async () => (await hostMessages(page)).map((message) => message.method))
    .toContain('ui/notifications/initialized')
  expect((await hostMessages(page)).find((message) => message.method === 'ui/initialize')?.params)
    .toMatchObject({ protocolVersion: '2026-01-26', appInfo: { name: expect.stringMatching(/scena/i) } })
  return { app: page.frameLocator('iframe[title="Scena MCP App"]'), blockedRequests }
}

export async function hostMessages(page: Page): Promise<RpcMessage[]> {
  return page.evaluate(() => (window as unknown as { mcpMessages: RpcMessage[] }).mcpMessages)
}

export async function toolCalls(page: Page) {
  return (await hostMessages(page)).filter((message) => message.method === 'tools/call')
    .map((message) => ({ name: message.params?.name, arguments: message.params?.arguments }))
}

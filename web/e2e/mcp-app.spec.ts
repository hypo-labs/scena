import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

const hostUrl = 'https://mcp-host.test/'
const appUrl = 'https://mcp-app.test/mcp-app.html'
const review = {
  review_id: 'd86c9238-aac8-4a0d-a218-07d2fbd87200',
  review_url: 'https://reviews.test/reviews/d86c9238-aac8-4a0d-a218-07d2fbd87200',
  title: 'Quarterly review',
  revision: 'a'.repeat(64),
  version: 4,
  open_threads: 2,
  total_threads: 3,
}
const nextReview = {
  ...review,
  review_id: '7c28db9f-08c1-4426-aa74-e60c7b1d9616',
  review_url: 'https://reviews.test/reviews/7c28db9f-08c1-4426-aa74-e60c7b1d9616',
  title: 'Second review',
}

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
async function openApp(
  page: Page,
  tool: string,
  structuredContent: Record<string, unknown>,
  responses: ToolResponse[] = [],
  meta?: Record<string, unknown>,
  options: { messagesEnabled?: boolean, autoSize?: boolean } = {},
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
          hostCapabilities: { serverTools: {}, openLinks: {}, ...options.messagesEnabled && { message: { text: {} } } },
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

async function hostMessages(page: Page): Promise<RpcMessage[]> {
  return page.evaluate(() => (window as unknown as { mcpMessages: RpcMessage[] }).mcpMessages)
}

async function toolCalls(page: Page) {
  return (await hostMessages(page)).filter((message) => message.method === 'tools/call')
    .map((message) => ({ name: message.params?.name, arguments: message.params?.arguments }))
}

function htmlResponse(html: string, next_offset: number | null = null) {
  return {
    review_id: review.review_id,
    review_url: review.review_url,
    title: review.title,
    revision: review.revision,
    html,
    next_offset,
  }
}

test('pages through reviews and opens a preview with keyboard controls in a narrow host', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const { app, blockedRequests } = await openApp(page, 'list_reviews', {
    reviews: [review], next_offset: 1, can_write: true,
  }, [
    {
      name: 'list_reviews', arguments: { offset: 1 },
      structuredContent: { reviews: [nextReview], next_offset: null, can_write: true },
    },
    {
      name: 'read_html', arguments: { review_id: review.review_id, revision: review.revision, offset: 0 },
      structuredContent: htmlResponse('<!doctype html><h1>Review summary</h1>'),
    },
  ])
  const reviewButton = app.getByRole('button', { name: review.title, exact: true })
  await expect(reviewButton).toBeVisible()
  await app.getByRole('button', { name: 'Enter fullscreen' }).click()
  await app.getByRole('button', { name: 'Exit fullscreen' }).click()
  await expect(app.getByRole('button', { name: 'Enter fullscreen' })).toBeVisible()
  expect((await hostMessages(page)).filter((message) => message.method === 'ui/request-display-mode')
    .map((message) => message.params)).toEqual([{ mode: 'fullscreen' }, { mode: 'inline' }])
  await app.getByRole('button', { name: 'Load more' }).click()
  await expect(app.getByRole('button', { name: nextReview.title, exact: true })).toBeVisible()
  await expect(reviewButton).toBeVisible()
  await reviewButton.focus()
  await expect(reviewButton).toBeFocused()
  await reviewButton.press('Enter')
  const preview = app.frameLocator('iframe[title="Static artifact preview"]')
  await expect(preview.getByRole('heading', { name: 'Review summary' })).toBeVisible()
  await expect(app.getByRole('button', { name: 'Open in Scena' })).toBeVisible()
  const dimensions = await app.locator('html').evaluate((element) => ({
    viewport: element.clientWidth, content: element.scrollWidth,
  }))
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport)
  expect(await toolCalls(page)).toEqual([
    { name: 'list_reviews', arguments: { offset: 1 } },
    { name: 'read_html', arguments: { review_id: review.review_id, revision: review.revision, offset: 0, limit: 32000 } },
  ])
  expect(blockedRequests).toEqual([])
})

test.describe('iPad inline host', () => {
  test.use({ viewport: { width: 655, height: 500 }, hasTouch: true, isMobile: true })

  test('fills an auto-sized host, scrolls inside the preview and starts each review at the top', async ({ page }) => {
    const reviews = [review, nextReview]
    const { app } = await openApp(page, 'list_reviews', {
      reviews, next_offset: null, can_write: false,
    }, reviews.map(item => ({
      name: 'read_html', arguments: { review_id: item.review_id },
      structuredContent: {
        ...item, next_offset: null,
        html: `<!doctype html><h1>${item.title}</h1><main style="height:2000px"></main><footer>End</footer>`,
      },
    })), undefined, { autoSize: true })
    const frame = app.locator('iframe[title="Static artifact preview"]')
    const preview = frame.contentFrame()
    await app.getByRole('button', { name: review.title, exact: true }).tap()
    await expect(preview.getByRole('heading', { name: review.title })).toBeInViewport()
    const nav = app.getByRole('navigation', { name: 'Review' })
    async function expectFill(width: number, height: number) {
      const top = await nav.evaluate(element => element.getBoundingClientRect().bottom)
      await expect.poll(() => frame.evaluate(element => {
        const rect = element.getBoundingClientRect()
        return [Math.round(rect.top), Math.round(rect.bottom), Math.round(rect.width)]
      })).toEqual([Math.round(top), height, width])
    }
    async function setMode(displayMode: 'fullscreen' | 'inline', width: number, height: number) {
      await page.setViewportSize({ width, height })
      await page.evaluate(({ displayMode, width, height }) => {
        window.frames[0]?.postMessage({
          jsonrpc: '2.0', method: 'ui/notifications/host-context-changed',
          params: { displayMode, containerDimensions: { width, height } },
        }, '*')
      }, { displayMode, width, height })
      await expect(app.locator('html')).toHaveAttribute('data-mode', displayMode)
      await expectFill(width, height)
    }
    await expectFill(655, 500)
    // An unresolved percentage height in a nested mobile frame falls back to 150px.
    await expect.poll(() => frame.evaluate(element => element.style.height)).toMatch(/^\d+px$/)
    await setMode('fullscreen', 1024, 768)
    await setMode('inline', 655, 500)
    const end = preview.getByText('End')
    await expect(end).not.toBeInViewport()
    await preview.locator('html').evaluate(element => { element.scrollTop = element.scrollHeight })
    await expect(end).toBeInViewport()
    await expect(nav).toBeInViewport()
    await app.getByRole('button', { name: 'Back to reviews' }).tap()
    await app.getByRole('button', { name: nextReview.title, exact: true }).tap()
    await expect(preview.getByRole('heading', { name: nextReview.title })).toBeInViewport()
    await expect(preview.locator('html')).toHaveJSProperty('scrollTop', 0)
  })
})

test('shows scroll-reveal content without running scripts and preserves CSS animations', async ({ page }) => {
  const scenaPreview = `<!doctype html>
    <style>
      .reveal{opacity:0}.reveal.shown{opacity:1}
      @keyframes enter{from{opacity:0}to{opacity:1}}
      p{animation:enter .1s both}
    </style>
    <h1 class="reveal">Quarterly results</h1><p>Highlights</p>
    <span class="reveal" aria-hidden="true">Decoration</span>
    <span class="reveal" hidden>Draft</span>
    <script>
      document.body.dataset.executed = 'yes'
      new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) entry.target.classList.add('shown')
      }).observe(document.querySelector('.reveal'))
    </script>`
  const { app } = await openApp(page, 'show_review', review, [], { scenaPreview })
  const frame = app.locator('iframe[title="Static artifact preview"]')
  await expect(frame).toHaveAttribute('sandbox', '')
  const preview = frame.contentFrame()
  const heading = preview.getByRole('heading', { name: 'Quarterly results' })
  await expect(heading).toBeInViewport()
  await expect(heading).toHaveCSS('opacity', '1')
  await expect(preview.getByText('Decoration')).toHaveCSS('opacity', '0')
  await expect(preview.getByText('Draft')).toBeHidden()
  await expect(preview.getByText('Highlights')).toHaveCSS('animation-name', 'enter')
  await expect(preview.locator('script')).toHaveCount(0)
  await expect(preview.locator('body')).not.toHaveAttribute('data-executed')
})

test('pins a paged review revision and isolates all artifact content from the host', async ({ page, context }) => {
  const attackOrigin = 'https://preview-escape.test'
  const attack = `top.postMessage({type:'preview-escape'}, '*'); fetch('${attackOrigin}/script');
    parent.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',
    params:{content:[],structuredContent:{reviews:[],next_offset:null}}}, '*')`
  const prefix = `<!doctype html><html lang="pt-BR" dir="rtl"><head><style>h1{background:url('${attackOrigin}/css')}</style>
    <script>${attack}</script></head><body class="paper"><h1>Review content</h1><!--`
  // The server counts Unicode characters rather than UTF-16 code units.
  const firstPage = prefix + '😀' + 'x'.repeat(32000 - Array.from(prefix).length - 1)
  const secondPage = `--><p>Last page of revision</p>
    <img src="${attackOrigin}/image" onerror="${attack}">
    <a target="_blank" href="${attackOrigin}/link" onclick="${attack}">External destination</a>
    <iframe src="${attackOrigin}/frame"></iframe></body></html>`
  const { app, blockedRequests } = await openApp(page, 'show_review', {
    ...review, can_write: true,
  }, [
    {
      name: 'read_html', arguments: { review_id: review.review_id, revision: review.revision, offset: 0 },
      structuredContent: htmlResponse(firstPage, 32000),
    },
    {
      name: 'read_html', arguments: { review_id: review.review_id, revision: review.revision, offset: 32000 },
      structuredContent: htmlResponse(secondPage),
    },
  ])
  const preview = app.frameLocator('iframe[title="Static artifact preview"]')
  await expect(preview.getByRole('heading', { name: 'Review content' })).toBeVisible()
  await expect(preview.getByText('Last page of revision')).toBeVisible()
  await expect(preview.locator('html')).toHaveAttribute('lang', 'pt-BR')
  await expect(preview.locator('body')).toHaveClass('paper')
  await expect(preview.locator('body')).toHaveCSS('direction', 'rtl')
  const requests = await toolCalls(page)
  expect(requests).toEqual([0, 32000].map((offset) => ({
    name: 'read_html', arguments: { review_id: review.review_id, revision: review.revision, offset, limit: 32000 },
  })))
  await expect(app.locator('iframe[title="Static artifact preview"]')).toHaveAttribute('sandbox', '')
  const destination = preview.getByText('External destination', { exact: true })
  await expect(destination).toBeVisible()
  await destination.click()
  await expect(preview.getByText('Last page of revision')).toBeVisible()
  expect(context.pages()).toHaveLength(1)
  expect(blockedRequests).toEqual([])
  expect(await hostMessages(page)).not.toContainEqual(expect.objectContaining({ type: 'preview-escape' }))
  expect(await toolCalls(page)).toEqual(requests)
  expect((await hostMessages(page)).filter((message) => message.method === 'ui/open-link')).toHaveLength(0)
  await app.getByRole('button', { name: 'Open in Scena' }).click()
  await expect.poll(async () => (await hostMessages(page))
    .find((message) => message.method === 'ui/open-link')?.params)
    .toEqual({ url: review.review_url })
})


test('recovers from an incorrect revision without rendering it or offering read-only writes', async ({ page }) => {
  const thread_id = '1aa754b4-9d2a-47b0-8f95-52d0fa3a4c6e'
  const readonly = { ...review, can_write: false }
  const { app, blockedRequests } = await openApp(page, 'show_review', readonly, [
    {
      name: 'read_html', arguments: { review_id: review.review_id, revision: review.revision, offset: 0 },
      structuredContent: { ...htmlResponse('<h1>Incorrect revision</h1>'), revision: 'b'.repeat(64) },
    },
    {
      name: 'read_html', arguments: { review_id: review.review_id, revision: review.revision, offset: 0 },
      structuredContent: htmlResponse('<h1 data-scena-anchor="heading">Correct revision</h1>'),
    },
    {
      name: 'read_feedback', structuredContent: {
        ...readonly, messages: [{ thread_id, reply_id: thread_id, lifecycle: 'open', body: 'Existing discussion' }],
        next_offset: null,
      },
    },
  ])
  await expect(app.getByRole('alert')).toContainText('The preview does not match this revision.')
  await expect(app.locator('iframe[title="Static artifact preview"]')).toHaveCount(0)
  await app.getByRole('button', { name: 'Retry preview' }).click()
  const preview = app.frameLocator('iframe[title="Static artifact preview"]')
  await expect(preview.getByRole('heading', { name: 'Correct revision' })).toBeVisible()
  await app.getByRole('button', { name: 'Feedback' }).click()
  await expect(app.getByText('Existing discussion')).toBeVisible()
  await expect(app.getByRole('button', { name: 'Send comment' })).toHaveCount(0)
  await expect(app.getByRole('button', { name: 'Reply', exact: true })).toHaveCount(0)
  expect((await toolCalls(page)).map((call) => call?.name)).toEqual(['read_html', 'read_html', 'read_feedback'])
  expect(blockedRequests).toEqual([])
})

test('posts an anchored comment and replies through the host while rendering returned feedback', async ({ page }) => {
  const thread_id = '650a6b30-43fd-419f-8551-806cb253c63d'
  const reply_id = '09dd4905-9806-43b8-897e-d3075432a56d'
  const thread_url = `${review.review_url}?thread=${thread_id}`
  const message = {
    thread_id, thread_url, reply_id: thread_id, revision: review.revision,
    original_revision: review.revision, lifecycle: 'open',
    body: 'Clarify the pricing.', created_at: '2026-12-01T00:00:00Z', deleted: false,
    actor: { role: 'agent', name: 'QA reviewer' },
    target: { anchor: 'pricing' }, original_target: { anchor: 'pricing' },
  }
  const reply = { ...message, reply_id, body: 'Pricing updated.' }
  const feedback = (messages: Record<string, unknown>[]) => ({
    ...review, can_write: true, messages, next_offset: null,
  })
  const { app, blockedRequests } = await openApp(page, 'show_review', {
    ...review, can_write: true,
  }, [
    { name: 'read_feedback', structuredContent: feedback([]) },
    {
      name: 'comment',
      arguments: { review_id: review.review_id, revision: review.revision, anchor: 'pricing', body: message.body },
      structuredContent: { review_id: review.review_id, thread_id, thread_url, revision: review.revision },
    },
    { name: 'read_feedback', structuredContent: feedback([message]) },
    {
      name: 'reply', arguments: { review_id: review.review_id, thread_id, body: reply.body },
      structuredContent: { review_id: review.review_id, thread_id, thread_url, reply_id },
    },
    { name: 'read_feedback', structuredContent: feedback([message, reply]) },
  ], { scenaPreview: '<!doctype html><html><body><h1 data-scena-anchor="overview">Overview</h1><h2 data-scena-anchor="pricing">Pricing</h2><p data-scena-anchor="a"></p><p data-scena-anchor="a"></p><p data-scena-anchor=" b "></p></body></html>' })
  const preview = app.frameLocator('iframe[title="Static artifact preview"]')
  await expect(preview.getByRole('heading', { name: 'Pricing' })).toBeVisible()
  await app.getByRole('button', { name: 'Feedback' }).click()
  await expect(app.locator('select option')).toHaveCount(3)
  await expect(app.locator('select option').last()).toHaveAttribute('value', ' b ')
  await app.getByRole('combobox', { name: 'Anchor', exact: true }).selectOption('pricing')
  await app.getByLabel('Comment', { exact: true }).fill(message.body)
  await app.getByRole('button', { name: 'Send comment' }).click()
  await expect(app.getByRole('article').getByText(message.body, { exact: true })).toBeVisible()
  await app.getByRole('button', { name: 'Reply', exact: true }).click()
  await app.getByLabel('Reply', { exact: true }).fill(reply.body)
  await app.getByRole('button', { name: 'Send reply' }).click()
  await expect(app.locator('article .message').getByText(reply.body, { exact: true })).toBeVisible()
  const calls = await toolCalls(page)
  expect(calls.map((call) => call?.name)).toEqual([
    'read_feedback', 'comment', 'read_feedback', 'reply', 'read_feedback',
  ])
  const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
  const commentAttempt = calls[1]?.arguments?.attempt
  const replyAttempt = calls[3]?.arguments?.attempt
  expect(commentAttempt).toMatch(uuid)
  expect(replyAttempt).toMatch(uuid)
  expect(replyAttempt).not.toEqual(commentAttempt)
  expect(calls[3]?.arguments).not.toHaveProperty('revision')
  expect(blockedRequests).toEqual([])
})

const canvas = {
  canvas_id: '84d8193a-503c-4507-aaa2-89bd237a6210',
  canvas_url: 'https://reviews.test/boards/84d8193a-503c-4507-aaa2-89bd237a6210',
  title: 'Checkout canvas',
  version: 3,
  can_write: true,
  role: 'editor',
  background: '#faf9f6',
  objects: [
    { id: 'alpha', kind: 'artifact', review: review.review_id, text: 'Checkout', x: 0, y: 0, w: 640, h: 480 },
    { id: 'beta', kind: 'note', text: 'Sticky', x: 680, y: 0, w: 180, h: 160 },
  ],
  next_offset: null,
}

test('opens a canvas from the catalog and follows its linked review', async ({ page }) => {
  const { app, blockedRequests } = await openApp(page, 'list_canvases', {
    canvases: [canvas], next_offset: null, can_write: true,
  }, [
    {
      name: 'read_canvas', arguments: { canvas_id: canvas.canvas_id }, structuredContent: canvas,
    },
    {
      name: 'show_review', arguments: { review_id: review.review_id }, structuredContent: { ...review, can_write: true },
    },
    {
      name: 'read_html', arguments: { review_id: review.review_id, revision: review.revision, offset: 0 },
      structuredContent: htmlResponse('<!doctype html><h1>Linked review content</h1>'),
    },
  ])
  await app.getByRole('button', { name: canvas.title, exact: true }).click()
  await expect(app.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await expect(app.getByRole('button', { name: 'Sticky', exact: true })).toBeVisible()
  await app.getByRole('button', { name: 'Zoom in' }).click()
  await app.getByRole('button', { name: 'Fit canvas' }).click()
  await app.getByRole('button', { name: 'Checkout', exact: true }).click()
  await app.getByRole('button', { name: 'Open review' }).click()
  const preview = app.frameLocator('iframe[title="Static artifact preview"]')
  await expect(preview.getByRole('heading', { name: 'Linked review content' })).toBeVisible()
  expect(await toolCalls(page)).toEqual([
    expect.objectContaining({ name: 'read_canvas', arguments: expect.objectContaining({ canvas_id: canvas.canvas_id }) }),
    { name: 'show_review', arguments: { review_id: review.review_id } },
    { name: 'read_html', arguments: { review_id: review.review_id, revision: review.revision, offset: 0, limit: 32000 } },
  ])
  expect(blockedRequests).toEqual([])
})

test('opens Create and sends only the reviewed prompt on request', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 600 })
  const { app, blockedRequests } = await openApp(page, 'open_scena', {
    start: 'create', can_read_canvases: true, can_create_canvas: true, can_write: true,
  }, [], undefined, { messagesEnabled: true })
  const button = (name: string) => app.getByRole('button', { name, exact: true })
  await expect(button('Create')).toHaveAttribute('aria-pressed', 'true')
  await button('Interactive').click()
  await button('Signal').click()
  await app.getByRole('textbox', { name: 'Brief' }).fill('Compare two delivery routes')
  const prompt = await app.getByRole('textbox', { name: 'Prompt' }).inputValue()
  for (const phrase of ['Compare two delivery routes', 'starter-interactive', 'taste-signal', 'inspect_html']) {
    expect(prompt).toContain(phrase)
  }
  const sent = async () => (await hostMessages(page)).filter(message => message.method === 'ui/message')
  expect(await sent()).toHaveLength(0)
  await button('Send to chat').click()
  await expect.poll(sent).toHaveLength(1)
  expect((await sent())[0]?.params).toEqual(expect.objectContaining({
    role: 'user', content: [{ type: 'text', text: prompt }],
  }))
  await button('Canvas').click()
  await expect(button('Signal')).toHaveCount(0)
  expect(await toolCalls(page)).toEqual([])
  expect(blockedRequests).toEqual([])
})

test('offers a selectable brief without chat messaging or canvas access', async ({ page }) => {
  const { app } = await openApp(page, 'open_scena', {
    start: 'create', can_read_canvases: false, can_create_canvas: false, can_write: false,
  })
  await expect(app.getByRole('button', { name: 'Canvas', exact: true })).toHaveCount(0)
  await expect(app.getByRole('button', { name: 'Send to chat' })).toHaveCount(0)
  await app.getByRole('textbox', { name: 'Brief' }).fill('Quarterly plan')
  await app.getByRole('button', { name: 'Select prompt' }).click()
  await expect(app.getByRole('textbox', { name: 'Prompt' })).toHaveValue(/taste-paper/)
  expect(await toolCalls(page)).toEqual([])
})

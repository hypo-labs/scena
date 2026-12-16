import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'

const binary = fileURLToPath(new URL('../../target/debug/scena', import.meta.url))
const html = readFileSync(new URL('../../tests/fixtures/proposal.html', import.meta.url), 'utf8')

async function availablePort() {
  const socket = createServer().listen(0, '127.0.0.1')
  await once(socket, 'listening')
  const address = socket.address()
  socket.close()
  await once(socket, 'close')
  if (!address || typeof address === 'string') throw Error('Missing test port')
  return address.port
}

test('opens the HTML gallery and returns to the conversation from Reviews', async ({ page, request }) => {
  const port = await availablePort()
  const origin = 'http://127.0.0.1:' + port
  const preview = 'http://localhost:' + port
  const data = mkdtempSync(join(tmpdir(), 'scena-catalog-'))
  const server = spawn(binary, ['serve', '--listen', '127.0.0.1:' + port, '--data-dir', data,
    '--public-url', origin, '--preview-origin', preview])
  const exited = once(server, 'exit')
  try {
    await expect.poll(async () => request.get(origin + '/healthz').then(r => r.ok(), () => false)).toBe(true)
    for (const title of ['Cutover plan', 'Service migration']) {
      const result = await request.post(origin + '/api/publish', { data: { title, html } })
      expect(result.ok()).toBe(true)
    }
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(origin)
    await expect(page.locator('.brand-bar')).toHaveCSS('height', '44px')
    const search = page.getByRole('searchbox', { name: 'Search by title' })
    await expect(search).toBeVisible()
    const centers = await page.locator('header h1, .catalog-search, .catalog-search svg, .catalog-search input')
      .evaluateAll(nodes => nodes.map(node => {
        const box = node.getBoundingClientRect()
        return box.top + box.height / 2
      }))
    expect(centers).toHaveLength(4)
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1)
    await search.fill('migration')
    const frame = page.locator('iframe')
    await expect(frame).toHaveCount(1)
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    await expect(frame).toHaveAttribute('src', new RegExp('^' + preview + '/preview/'))
    await expect(frame.contentFrame().getByText('2. Cut over')).toBeVisible()
    await page.getByRole('button', { name: 'Compact list' }).click()
    await expect(frame).toHaveCount(0)
    await page.getByRole('button', { name: 'Show gallery' }).click()
    await search.fill('missing')
    await expect(page.getByText('No matching artifacts.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await page.getByLabel('Sort by').selectOption('Title')
    await expect(page.locator('.catalog-title').first()).toHaveText('Cutover plan')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.locator('iframe')).toHaveCount(2)
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await page.getByRole('link', { name: 'Service migration', exact: true }).click()
    await page.getByRole('button', { name: 'Skip' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Ready$/ })).toBeAttached()
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await expect(page.getByRole('banner')).toHaveCount(0)
    expect(await page.locator('iframe').boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    const home = page.getByRole('link', { name: 'All artifacts' })
    await expect(home).toHaveAttribute('href', '/')
    await page.getByRole('button', { name: 'Pick element', exact: true }).click()
    await page.frameLocator('iframe').getByText('2. Cut over').click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Can we roll back?')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByRole('button', { name: 'Expand review controls' })).toBeVisible()
    await expect(home).toBeHidden()
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await home.click()
    await page.getByRole('button', { name: /^Reviews/ }).click()
    await expect(page.getByText('Can we roll back?')).toBeVisible()
    await page.getByRole('button', { name: 'Open only' }).click()
    await page.getByRole('link', { name: 'Service migration', exact: true }).click()
    await expect(page.locator('[data-thread-row]')).toContainText('Can we roll back?')
  } finally {
    server.kill()
    await exited
    rmSync(data, { recursive: true, force: true })
  }
})

test('waits for canvases and preserves the filtered list through temporary failures', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.clock.install()
    let releaseBoards: () => void = () => {}
    const firstResponse = new Promise<void>(resolve => { releaseBoards = resolve })
    let outcome: 'success' | 'network' | 408 | 429 | 503 | 'denied' = 'success'
    let title = board.title
    await page.route('**/api/boards', async route => {
      await firstResponse
      if (outcome === 'network') return route.abort('failed')
      if (typeof outcome === 'number') return route.fulfill({ status: outcome })
      if (outcome === 'denied') return route.fulfill({ status: 403 })
      return route.fulfill({ json: [{ ...board, title }] })
    })

    const reviews = page.waitForResponse('**/api/reviews')
    await page.goto(origin)
    await reviews
    await expect(page.getByText('Loading artifacts…')).toBeVisible()
    await expect(page.getByRole('heading', { name: /No artifacts/ })).toHaveCount(0)
    releaseBoards()

    const canvas = page.getByRole('link', { name: board.title, exact: true })
    await expect(canvas).toBeVisible()
    const search = page.getByRole('searchbox', { name: 'Search by title' })
    await search.fill(board.title)
    await page.getByLabel('Sort by').selectOption('Title')
    await page.getByRole('button', { name: 'Compact list' }).click()

    outcome = 503
    await page.clock.runFor(5000)
    const failure = page.getByText('Could not load canvases.')
    await expect(failure).toBeVisible()
    const stale = page.getByText('Some results may be out of date.')
    await expect(stale).toBeVisible()
    await expect(canvas).toBeVisible()

    outcome = 'network'
    const retry = page.getByRole('button', { name: 'Try again' })
    const networkFailure = page.waitForEvent('requestfailed', {
      predicate: req => req.url() === origin + '/api/boards',
    })
    await retry.click()
    await networkFailure
    await expect(canvas).toBeVisible()

    title = board.title + ' updated'
    for (const status of [408, 429] as const) {
      outcome = status
      const response = page.waitForResponse(r => r.url() === origin + '/api/boards' && r.status() === status)
      await retry.click()
      await response
      await expect(retry).toBeEnabled()
      await expect(canvas).toBeVisible()
      await expect(stale).toBeVisible()
    }
    outcome = 'success'
    await retry.click()
    const updatedCanvas = page.getByRole('link', { name: title, exact: true })
    await expect(updatedCanvas).toBeVisible()
    await expect(failure).toHaveCount(0)
    await expect(stale).toHaveCount(0)
    await expect(search).toHaveValue(board.title)
    await expect(page.getByLabel('Sort by')).toHaveValue('Title')
    await expect(page.getByRole('button', { name: 'Show gallery' })).toBeVisible()

    outcome = 'denied'
    await page.clock.runFor(5000)
    await expect(page.getByText('You don’t have access to canvases.')).toBeVisible()
    await expect(updatedCanvas).toHaveCount(0)
    await expect(page.getByRole('heading', { name: /No artifacts/ })).toHaveCount(0)
  })
})

test('cancels a pending catalog request when a retry starts', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    let retrying = false
    await page.route('**/api/reviews', route => retrying ? route.fulfill({ json: [] }) : route.fulfill({ status: 503 }))
    await page.route('**/api/boards', async route => {
      if (retrying) await route.fulfill({ json: [board] })
    })

    const firstBoards = page.waitForRequest('**/api/boards')
    await page.goto(origin)
    const pending = await firstBoards
    const canceled = page.waitForEvent('requestfailed', { predicate: req => req === pending })
    await expect(page.getByText('Could not load HTML artifacts.')).toBeVisible()

    retrying = true
    await page.getByRole('button', { name: 'Try again' }).click()
    await canceled
    await expect(page.getByRole('link', { name: board.title, exact: true })).toBeVisible()
    await expect(page.getByText('Could not load HTML artifacts.')).toHaveCount(0)
  })
})

for (const endpoint of ['boards', 'reviews']) {
  test(`expires the hosted session when the ${endpoint} catalog request returns 401`, async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      await page.clock.install()
      const published = await request.post(origin + '/api/publish', { data: { title: 'Artifact QA', html } })
      expect(published.ok()).toBe(true)
      await page.route(origin + '/', async route => {
        const response = await route.fetch()
        const body = (await response.text()).replace('content="hosted"', 'content="authenticated"')
        await route.fulfill({ response, body })
      })
      let expired = false
      await page.route('**/api/auth/session', route => route.fulfill({ json: {
        providers: [{ id: 'test', label: 'Test', login_url: '/login' }],
        authenticated: !expired,
        user: { id: 'owner', name: 'Owner', email: null },
        csrf_token: 'test-token',
      } }))
      await page.route('**/api/' + endpoint, route => expired ? route.fulfill({ status: 401 }) : route.continue())

      await page.goto(origin)
      const canvas = page.getByRole('link', { name: board.title, exact: true })
      const artifact = page.getByRole('link', { name: 'Artifact QA', exact: true })
      await expect(canvas).toBeVisible()
      await expect(artifact).toBeVisible()
      expired = true
      await page.clock.runFor(5000)
      await expect(page.getByRole('heading', { name: 'Sign in to Scena' })).toBeVisible()
      await expect(canvas).toHaveCount(0)
      await expect(artifact).toHaveCount(0)
    })
  })
}

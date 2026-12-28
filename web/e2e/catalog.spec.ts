import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'
import { withHosted } from './hosted-fixture'

const html = readFileSync(new URL('../../tests/fixtures/proposal.html', import.meta.url), 'utf8')

test('serves branded home screen icons and splash screens', async ({ page, request }) => {
  await withHosted(request, async origin => {
    await page.goto(origin)
    const manifestUrl = await page.locator('link[rel="manifest"]').getAttribute('href')
    expect(manifestUrl).toBe('/assets/scena.webmanifest')
    const cdp = await page.context().newCDPSession(page)
    const { errors } = await cdp.send('Page.getAppManifest')
    expect(errors).toEqual([])
    await cdp.detach()
    const response = await request.get(origin + manifestUrl)
    expect(response.ok()).toBe(true)
    expect(response.headers()['content-type']).toContain('application/manifest+json')
    const manifest = await response.json()
    expect(manifest).toMatchObject({
      name: 'Scena',
      short_name: 'Scena',
      start_url: '/',
      scope: '/',
      display: 'standalone',
      background_color: '#F7EFE2',
      theme_color: '#F7EFE2',
      icons: [
        { src: 'scena-icon-192.png', sizes: '192x192', purpose: 'any maskable' },
        { src: 'scena-icon-512.png', sizes: '512x512', purpose: 'any maskable' },
      ],
    })
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'Scena')
    await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes')
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/assets/scena-icon-180.png')
    const startupLinks = await page.locator('link[rel="apple-touch-startup-image"]').evaluateAll(links =>
      links.map(link => ({ href: link.getAttribute('href'), media: link.getAttribute('media') })))
    expect(startupLinks).toContainEqual({
      href: '/assets/scena-startup-1179x2556.png',
      media: '(device-width: 393px) and (device-height: 852px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)',
    })
    expect(startupLinks).toContainEqual({
      href: '/assets/scena-startup-2388x1668.png',
      media: '(device-width: 834px) and (device-height: 1194px) and (-webkit-device-pixel-ratio: 2) and (orientation: landscape)',
    })
    for (const [name, width, height] of [
      ['scena-icon-180.png', 180, 180],
      ['scena-icon-192.png', 192, 192],
      ['scena-icon-512.png', 512, 512],
      ['scena-startup-1179x2556.png', 1179, 2556],
      ['scena-startup-2388x1668.png', 2388, 1668],
    ] as const) {
      const png = await request.get(origin + '/assets/' + name)
      expect(png.ok()).toBe(true)
      expect(png.headers()['content-type']).toContain('image/png')
      const bytes = await png.body()
      expect(bytes.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      expect(bytes.readUInt32BE(16)).toBe(width)
      expect(bytes.readUInt32BE(20)).toBe(height)
    }
  })
})

test('opens the HTML gallery and returns to the conversation from With comments', async ({ page, request }) => {
  await withHosted(request, async (origin, preview) => {
    for (const title of ['Cutover plan', 'Service migration']) {
      const result = await request.post(origin + '/api/publish', { data: { title, html } })
      expect(result.ok()).toBe(true)
    }
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.goto(origin)
    await expect(page.locator('.catalog-bar')).toHaveCSS('height', '58px')
    const search = page.getByRole('searchbox', { name: 'Search by title' })
    await expect(search).toBeVisible()
    await expect(search).toHaveCSS('height', '44px')
    await expect(search).toHaveCSS('font-size', '14px')
    await expect(search).toHaveCSS('border-radius', '9px')
    await expect(search).toHaveCSS('border-color', 'rgb(150, 136, 124)')
    const centers = await page.locator('.catalog-hero h1, .catalog-search, .catalog-search svg, .catalog-search input')
      .evaluateAll(nodes => nodes.map(node => {
        const box = node.getBoundingClientRect()
        return box.top + box.height / 2
      }))
    expect(centers).toHaveLength(4)
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(3)
    await search.fill('migration')
    const frame = page.locator('iframe')
    await expect(frame).toHaveCount(1)
    await expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    await expect(frame).toHaveAttribute('src', new RegExp('^' + preview + '/preview/'))
    await expect(frame.contentFrame().getByText('2. Cut over')).toBeVisible()
    await page.getByRole('button', { name: 'List view' }).click()
    await expect(page.locator('[data-catalog]')).toHaveAttribute('data-catalog', 'list')
    await expect(frame).toHaveCount(1)
    await page.getByRole('button', { name: 'Gallery view' }).click()
    await search.fill('missing')
    await expect(page.getByText('No matching items.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await page.getByLabel('Sort by').selectOption('Title')
    await expect(page.locator('.catalog-title').first()).toHaveText('Cutover plan')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('link', { name: 'Cutover plan', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Service migration', exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
    await page.getByRole('link', { name: 'Service migration', exact: true }).click()
    await page.getByRole('button', { name: 'Skip' }).click()
    await expect(page.getByRole('status').filter({ hasText: /^Ready$/ })).toBeAttached()
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await expect(page.getByRole('banner')).toHaveCount(0)
    expect(await page.locator('iframe').boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 844 })
    const options = page.getByRole('button', { name: 'Preview options' })
    await options.click()
    const home = page.getByRole('menuitem', { name: 'Home' })
    await expect(home).toHaveAttribute('href', '/')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.frameLocator('iframe').getByText('2. Cut over').click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Can we roll back?')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByRole('button', { name: 'Expand review controls' })).toBeVisible()
    await expect(home).toBeHidden()
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await options.click()
    await home.click()
    await page.getByRole('button', { name: /^With comments/ }).click()
    await expect(page.getByText('Can we roll back?')).toBeVisible()
    await page.getByRole('checkbox', { name: 'Open only' }).click()
    await page.getByRole('link', { name: 'Service migration', exact: true }).click()
    await expect(page.locator('[data-thread-row]')).toContainText('Can we roll back?')
  })
})

test('returns to open and resolved canvas discussions from With comments', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const thread = { id: 'feedback', kind: 'thread', x: 100, y: 100, w: 24, h: 24,
      messages: [{ name: 'Reviewer', text: 'Check this area' }] }
    const result = await request.post(api, { data: { version: board.version, put: [thread] } })
    expect(result.ok()).toBe(true)
    await page.setViewportSize({ width: 390, height: 844 })
    for (const resolved of [false, true]) {
      if (resolved) {
        const current = await (await request.get(api)).json()
        const update = await request.post(api, { data: { version: current.version, put: [{ ...thread, resolved }] } })
        expect(update.ok()).toBe(true)
      }
      await page.goto(origin)
      await page.getByRole('button', { name: 'With comments 1' }).click()
      const link = page.getByRole('link', { name: board.title, exact: true })
      await page.getByLabel('Open only').check()
      if (resolved) {
        await expect(link).toHaveCount(0)
        await page.getByLabel('Open only').uncheck()
      }
      await expect(link).toHaveAttribute('href', '/boards/' + board.id + '?threads=' + (resolved ? 'resolved' : 'open'))
      await link.click()
      const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
      await inbox.getByRole('button', { name: /Check this area/ }).click()
      await expect(page.getByRole('article', { name: 'Conversation' })).toContainText('Check this area')
    }
  })
})

test('keeps distant catalog entries keyboard accessible and checks open menus against each poll', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const boards = Array.from({ length: 300 }, (_, index) => ({
      id: 'item-' + index, title: 'Canvas ' + index, version: board.version,
      updated_at: '2026-01-01T00:00:00Z', can_delete: true,
    }))
    await page.route('**/api/boards', route => route.fulfill({ json: boards }))
    await page.route('**/api/boards/*', route => route.fulfill({ json: board }))
    await page.goto(origin)
    const titles = page.locator('.catalog-title')
    await expect(titles).toHaveCount(300)
    await expect(titles.last()).toHaveText('Canvas 299')
    await expect(titles.last()).not.toBeInViewport()
    await titles.last().focus()
    await page.keyboard.press('Tab')
    const trigger = page.getByRole('button', { name: 'Options for Canvas 299' })
    await expect(trigger).toBeFocused()
    await page.keyboard.press('Enter')
    const rename = page.getByRole('menuitem', { name: 'Rename' })
    await expect(rename).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(trigger).toBeFocused()

    await page.keyboard.press('ArrowDown')
    await expect(rename).toBeVisible()
    boards[299]!.can_delete = false
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(rename).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: 'Delete canvas' })).toHaveCount(0)
    await expect(page.getByRole('menuitem', { name: 'Open canvas' })).toBeVisible()
    boards.pop()
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(titles).toHaveCount(299)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await page.getByRole('button', { name: 'Options for Canvas 298' }).click()
    await expect(rename).toBeVisible()
  })
})

test('omits single-canvas artifacts until they appear on a second canvas', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const publish = await request.post(origin + '/api/publish', { data: { title: 'Checkout', html } })
    expect(publish.ok()).toBe(true)
    const review = (await publish.json()).review_id as string
    const placement = { id: 'one', kind: 'artifact', review, x: 0, y: 0, w: 400, h: 300 }
    const api = origin + '/api/boards'
    const add = await request.post(api + '/' + board.id, {
      data: { version: board.version, put: [placement, { ...placement, id: 'two', x: 450 }] },
    })
    expect(add.ok()).toBe(true)
    await page.goto(origin)
    const canvas = page.getByRole('link', { name: board.title, exact: true })
    const artifact = page.getByRole('link', { name: 'Checkout', exact: true })
    await expect(canvas).toHaveAttribute('href', '/boards/' + board.id)
    await expect(page.getByRole('button', { name: 'All items 1' })).toBeVisible()
    for (const width of [1200, 480, 320]) {
      await page.emulateMedia({ colorScheme: width === 480 ? 'dark' : 'light' })
      await page.setViewportSize({ width, height: 750 })
      for (const view of ['Gallery view', 'List view']) {
        await page.getByRole('button', { name: view }).click()
        await canvas.click({ trial: true })
        await expect(artifact).toHaveCount(0)
        await expect(page.getByRole('button', { name: /artifact in /i })).toHaveCount(0)
        await expect(page.locator('.catalog-title')).toHaveText([board.title])
        expect(await page.locator('.catalog').evaluate(node => node.scrollWidth)).toBe(width)
      }
    }

    await page.setViewportSize({ width: 1200, height: 750 })
    const second = await request.post(api, { data: { title: 'Comparison', objects: [placement] } })
    expect(second.ok()).toBe(true)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.getByRole('button', { name: 'All items 3' })).toBeVisible()
    await expect(artifact).toBeVisible()
    await artifact.click()
    await expect(page).toHaveURL(origin + '/reviews/' + review)
  })
})

test('excludes single-canvas artifacts from search and filters but preserves Reviews', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const item = {
      review: 'example', revision: 'fixed', version: 1, title: 'Canvas QA proposal', canvas_id: board.id,
      updated_at: '2026-01-01T00:00:00Z', open_threads: 1, total_threads: 1,
    }
    await page.route('**/api/reviews', route => route.fulfill({ json: [item] }))
    await page.goto(origin)
    const link = page.getByRole('link', { name: item.title, exact: true })
    await page.getByRole('searchbox').fill('proposal')
    await expect(page.getByText('No matching items.')).toBeVisible()
    await page.getByRole('searchbox').clear()
    await page.getByLabel('Item type').selectOption('HTML artifact')
    await expect(page.getByText('No matching items.')).toBeVisible()
    await page.getByRole('button', { name: /^With comments/ }).click()
    await expect(link).toHaveAttribute('href', '/reviews/example?threads=open')
    await page.getByRole('button', { name: /^All items/ }).click()
    await expect(link).toHaveCount(0)
  })
})

test('shows the owner without a version and refreshes names independently of revisions', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const item = {
      review: 'example', revision: 'fixed', version: 27, title: 'Proposal', updated_at: '2026-01-01T00:00:00Z',
      open_threads: 1, total_threads: 1, owner_name: 'Ana Silva' as string | undefined,
    }
    await page.route('**/api/reviews', route => route.fulfill({ json: [item] }))
    await page.goto(origin)
    const card = page.locator('.catalog-work').filter({ hasText: 'Proposal' })
    const owner = card.locator('.catalog-owner')
    await expect(owner).toContainText('Ana Silva')
    await expect(card).not.toContainText('v27')
    item.owner_name = 'LongName'.repeat(24)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(owner).toHaveAttribute('title', item.owner_name)
    await page.setViewportSize({ width: 360, height: 800 })
    for (const view of ['Gallery view', 'List view']) {
      await page.getByRole('button', { name: view }).click()
      await expect(owner).toBeVisible()
      await expect(card.locator('time')).toBeVisible()
      await expect(card.getByRole('link', { name: /1 open threads/ })).toHaveAttribute('href', '/reviews/example?threads=open')
      await expect(card).not.toContainText('v27')
      const catalog = page.locator('.catalog')
      expect(await catalog.evaluate(el => [el.scrollWidth, el.clientWidth])).toEqual([360, 360])
      const bounds = await card.boundingBox()
      const time = await card.locator('time').boundingBox()
      if (!bounds || !time) throw Error('Missing card or timestamp')
      expect(bounds.x).toBeGreaterThanOrEqual(0)
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(360)
      expect(time.x).toBeGreaterThanOrEqual(bounds.x)
      expect(time.x + time.width).toBeLessThanOrEqual(bounds.x + bounds.width)
    }
    item.owner_name = undefined
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(owner).toHaveCount(0)
    await expect(card.locator('time')).toBeVisible()
  })
})

test('refreshes relative times and discussion links when the artifact revision stays the same', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const updated = '2026-01-01T00:00:00Z'
    await page.clock.install({ time: new Date(updated) })
    const item = {
      review: 'example', revision: 'fixed', version: 1, title: 'Proposal', updated_at: updated,
      latest_message: 'Please check', open_threads: 1, total_threads: 1,
    }
    await page.route('**/api/reviews', route => route.fulfill({ json: [item] }))
    await page.goto(origin)
    await page.getByRole('button', { name: /^With comments/ }).click()
    const link = page.getByRole('link', { name: 'Proposal', exact: true })
    await expect(link).toHaveAttribute('href', '/reviews/example?threads=open')
    await expect(page.locator('.catalog-work time')).toHaveText('Just now')
    await page.clock.fastForward(60_000)
    await expect(page.locator('.catalog-work time')).toHaveText('1 min ago')
    item.open_threads = 0
    item.latest_message = 'Looks good'
    await page.clock.fastForward(5000)
    await expect(link).toHaveAttribute('href', '/reviews/example?threads=resolved')
    await expect(page.locator('.catalog-summary')).toHaveText('Looks good')
  })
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
    await expect(page.getByText('Loading items…')).toBeVisible()
    await expect(page.getByRole('heading', { name: /No items/ })).toHaveCount(0)
    releaseBoards()

    const canvas = page.getByRole('link', { name: board.title, exact: true })
    await expect(canvas).toBeVisible()
    const search = page.getByRole('searchbox', { name: 'Search by title' })
    await search.fill(board.title)
    await page.getByLabel('Sort by').selectOption('Title')
    await page.getByRole('button', { name: 'List view' }).click()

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
    await expect(page.getByRole('button', { name: 'List view' })).toHaveAttribute('aria-pressed', 'true')

    outcome = 'denied'
    await page.clock.runFor(5000)
    await expect(page.getByText('You don’t have access to canvases.')).toBeVisible()
    await expect(updatedCanvas).toHaveCount(0)
    await expect(page.getByRole('heading', { name: /No items/ })).toHaveCount(0)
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

test('keeps Home actions aligned and touch targets usable on narrow screens', async ({ page, request }) => {
  await withBoard(request, async origin => {
    await page.goto(origin)
    await expect(page.getByRole('button', { name: 'Import HTML' })).toBeEnabled()
    await page.getByLabel('Item type').selectOption('HTML artifact')
    await page.evaluate(() => document.fonts.ready)
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 740 })
      const actions = await page.locator('.catalog-hero-actions button').evaluateAll(buttons =>
        buttons.map(button => button.getBoundingClientRect().toJSON()))
      const search = await page.locator('.catalog-search').boundingBox()
      expect(actions[0].y).toBe(actions[1].y)
      expect(actions[0].width).toBeCloseTo(actions[1].width, 0)
      expect(actions[0].x).toBe(search!.x)
      expect(actions[1].right).toBe(search!.x + search!.width)
      expect(actions[0].height).toBeGreaterThanOrEqual(44)
      expect(search!.height).toBeGreaterThanOrEqual(44)
      await expect(page.getByRole('searchbox')).toHaveCSS('font-size', '16px')
      expect(await page.locator('.catalog').evaluate(node => node.scrollWidth)).toBe(width)
    }
  })
})

test('picks and drops one HTML file with feedback before publishing', async ({ page, request }) => {
  await withBoard(request, async origin => {
    await page.setViewportSize({ width: 320, height: 640 })
    await page.goto(origin)
    await page.getByRole('button', { name: 'Import HTML' }).click()
    const dialog = page.getByRole('dialog', { name: 'Import HTML' })
    const picker = dialog.getByRole('button', { name: /Choose an HTML file/ })
    const choose = page.waitForEvent('filechooser')
    await picker.press('Enter')
    await (await choose).setFiles({ name: 'large.html', mimeType: 'text/html', buffer: Buffer.alloc(5 * 1024 * 1024 + 1) })
    await expect(dialog.getByRole('alert')).toContainText('5 MiB')
    await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
    const file = { name: 'Proposal.htm', mimeType: 'text/html', buffer: Buffer.from(html) }
    await picker.drop({ files: [file, file] })
    await expect(dialog.getByRole('alert')).toContainText('one HTML file')
    await picker.drop({ files: { ...file, name: 'report.pdf', mimeType: 'application/pdf' } })
    await expect(dialog.getByRole('alert')).toContainText('Choose an HTML file')
    await picker.drop({ files: { ...file, name: 'unbroken'.repeat(20) + '.html' } })
    await expect(dialog.getByRole('alert')).toHaveCount(0)
    expect(await dialog.evaluate(node => node.scrollWidth)).toBeLessThan(320)
    await dialog.getByRole('button', { name: /Choose another file/ }).drop({ files: file })
    await expect(dialog.getByRole('status')).toContainText('Selected Proposal.htm')
    expect(await (await request.get(origin + '/api/reviews')).json()).toEqual([])
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByRole('link', { name: 'Proposal', exact: true })).toBeVisible()
  })
})

test('keeps the same canvas loader while checking the hosted session and reading the board', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const url = origin + '/boards/' + board.id
    const api = origin + '/api/boards/' + board.id
    await page.route(url, async route => {
      const response = await route.fetch()
      await route.fulfill({ response, body: (await response.text()).replace('content="hosted"', 'content="authenticated"') })
    })
    let signIn!: () => void
    let loadBoard!: () => void
    const session = new Promise<void>(resolve => { signIn = resolve })
    const snapshot = new Promise<void>(resolve => { loadBoard = resolve })
    await page.route('**/api/auth/session', async route => {
      await session
      await route.fulfill({ json: {
        providers: [{ id: 'google', label: 'Google', login_url: '/login' }],
        authenticated: true,
        user: { id: 'owner', name: 'Owner', email: null },
        csrf_token: 'test-token',
      } })
    })
    await page.route(api, async route => { await snapshot; await route.continue() })
    await page.goto(url)
    const status = page.getByRole('status').filter({ hasText: 'Opening canvas' })
    await expect(page.getByRole('heading', { name: 'Checking sign-in' })).toHaveCount(0)
    await expect(status).toBeVisible()
    await expect(status).toHaveCSS('transition-duration', '0s')
    const logo = await status.getByRole('img', { name: 'Scena' }).elementHandle()
    const reading = page.waitForRequest(api)
    signIn()
    await reading
    expect(await logo.isVisible()).toBe(true)
    loadBoard()
    await expect(status).toBeHidden()
    await expect(page.getByRole('main', { name: 'Canvas workspace' })).toBeVisible()
  })
})

test('keeps one loading screen through the editor download and first canvas read', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    let loadEditor!: () => void
    let loadBoard!: () => void
    const editor = new Promise<void>(resolve => { loadEditor = resolve })
    const snapshot = new Promise<void>(resolve => { loadBoard = resolve })
    await page.route('**/canvas-app-*.js', async route => { await editor; await route.continue() })
    const api = origin + '/api/boards/' + board.id
    await page.route(api, async route => { await snapshot; await route.continue() })
    await page.goto(origin + '/boards/' + board.id, { waitUntil: 'commit' })
    const status = page.getByRole('status').filter({ hasText: 'Opening canvas' })
    const logo = status.getByRole('img', { name: 'Scena' })
    await expect(logo).toBeVisible()
    const first = await logo.elementHandle()
    const reading = page.waitForRequest(api)
    loadEditor()
    await reading
    expect(await first.isVisible()).toBe(true)
    await expect(page.locator('.canvas-app')).toHaveAttribute('inert', '')
    loadBoard()
    await expect(status).toBeHidden()
    await expect(page.getByRole('main', { name: 'Canvas workspace' })).toBeVisible()
  })
})

test('retries a lost canvas response and creates another canvas on the next explicit action', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const api = origin + '/api/boards'
    const attempts: string[] = []
    let firstId = ''
    await page.route(api, async route => {
      if (route.request().method() !== 'POST') return route.continue()
      attempts.push(route.request().postDataJSON().attempt)
      if (attempts.length !== 1) return route.continue()
      const saved = await route.fetch()
      expect(saved.ok()).toBe(true)
      firstId = (await saved.json()).id
      await route.abort()
    })
    await page.goto(origin)
    const create = page.getByRole('button', { name: 'New canvas' })
    await create.dblclick()
    await expect(page.getByRole('alert')).toContainText('Canvas creation unconfirmed')
    await expect(create).toBeDisabled()
    expect(attempts).toEqual([expect.any(String)])
    await page.getByRole('button', { name: 'Retry canvas' }).click()
    await expect(page).toHaveURL(origin + '/boards/' + firstId)
    expect(attempts).toEqual([attempts[0], attempts[0]])
    expect(await (await request.get(api)).json()).toHaveLength(2) // Includes the fixture canvas.

    await page.goto(origin)
    await create.click()
    await expect(page).toHaveURL(/\/boards\/[\da-f-]+$/)
    expect(attempts).toHaveLength(3)
    expect(attempts[2]).not.toBe(attempts[0])
    expect(await (await request.get(api)).json()).toHaveLength(3)
  })
})

test('retries a lost import response and still allows two copies of the same HTML file', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const posts: string[] = []
    await page.route(origin + '/api/publish', async route => {
      posts.push(route.request().postData()!)
      if (posts.length !== 1) return route.continue()
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort()
    })
    await page.goto(origin)
    const dialog = page.getByRole('dialog', { name: 'Import HTML' })
    const submit = dialog.getByRole('button', { name: 'Import', exact: true })
    async function chooseFile() {
      await page.getByRole('button', { name: 'Import HTML' }).click()
      await dialog.getByLabel('HTML file').setInputFiles({ name: 'Plan.html', mimeType: 'text/html', buffer: Buffer.from(html) })
    }
    await chooseFile()
    await submit.dblclick()
    await expect(dialog.getByRole('alert')).toContainText('Import unconfirmed')
    await expect(dialog.getByLabel('HTML file')).toBeDisabled()
    expect(posts).toHaveLength(1)
    await dialog.getByRole('button', { name: 'Retry import' }).click()
    const copies = page.getByRole('link', { name: 'Plan', exact: true })
    await expect(copies).toHaveCount(1)
    expect(posts).toEqual([posts[0], posts[0]])
    await chooseFile()
    await submit.click()
    await expect(copies).toHaveCount(2)
    expect(posts).toHaveLength(3)
    expect(JSON.parse(posts[2]!).attempt).not.toBe(JSON.parse(posts[0]!).attempt)
    expect(await (await request.get(origin + '/api/reviews')).json()).toHaveLength(2)
  })
})

test('imports a copy, creates distinct canvas titles, and renames both resource types', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const original = '\uFEFF<!doctype html><html><title>Imported file</title><h1>Imported content</h1><p>café</p></html>'
    await page.goto(origin)
    await expect(page.locator('.catalog-context')).toContainText(new URL(origin).host)
    await page.getByRole('button', { name: 'Import HTML' }).click()
    const importing = page.getByRole('dialog', { name: 'Import HTML' })
    await expect(importing.getByRole('button', { name: 'Import', exact: true })).toBeDisabled()
    await importing.getByLabel('HTML file').setInputFiles({
      name: 'Invalid encoding.html', mimeType: 'text/html',
      buffer: Buffer.concat([Buffer.from('<h1>Invalid encoding</h1>'), Buffer.from([0xff])]),
    })
    await importing.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(importing.getByRole('alert')).toContainText('Choose an HTML file encoded as UTF-8.')
    expect(await (await request.get(origin + '/api/reviews')).json()).toEqual([])
    await importing.getByLabel('HTML file').setInputFiles({ name: 'Imported file.html', mimeType: 'text/html', buffer: Buffer.from(original) })
    await importing.getByRole('button', { name: 'Import', exact: true }).click()
    const imported = page.getByRole('link', { name: 'Imported file', exact: true })
    await expect(imported).toBeVisible()
    await expect(page.locator('iframe').contentFrame().getByText('Imported content')).toBeVisible()
    const artifactId = (await imported.getAttribute('href'))!.split('/').at(-1)!
    const exportResponse = await request.get(origin + '/api/reviews/' + artifactId + '/export')
    expect(await exportResponse.body()).toEqual(Buffer.from(original))

    await page.getByLabel('Item type').selectOption('HTML artifact')
    await expect(page.getByRole('link', { name: board.title, exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Options for Imported file' }).click()
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    const renameArtifact = page.getByRole('dialog', { name: 'Rename artifact' })
    await renameArtifact.getByRole('textbox', { name: 'Title' }).fill('Renamed artifact')
    await renameArtifact.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('link', { name: 'Renamed artifact', exact: true })).toBeVisible()

    await page.getByLabel('Item type').selectOption('Canvas')
    await expect(page.getByRole('link', { name: 'Renamed artifact', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Options for ' + board.title }).click()
    await page.getByRole('menuitem', { name: 'Rename' }).click()
    const renameCanvas = page.getByRole('dialog', { name: 'Rename canvas' })
    await renameCanvas.getByRole('textbox', { name: 'Title' }).fill('Renamed canvas')
    await renameCanvas.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('link', { name: 'Renamed canvas', exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'New canvas' }).click()
    await expect(page).toHaveURL(/\/boards\/[\da-f-]+$/)
    await page.goto(origin)
    await expect(page.getByRole('link', { name: 'Untitled canvas', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'New canvas' }).click()
    await expect(page).toHaveURL(/\/boards\/[\da-f-]+$/)
    await page.goto(origin)
    await expect(page.getByRole('link', { name: 'Untitled canvas 2', exact: true })).toBeVisible()
  })
})

test('uses actual canvas marks in thumbnails', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const result = await request.post(origin + '/api/boards/' + board.id, { data: {
      version: board.version,
      put: [
        { id: 'shape', kind: 'ellipse', x: 0, y: 0, w: 220, h: 120, color: '#447744', filled: true },
        { id: 'note', kind: 'note', x: 250, y: 0, w: 220, h: 150, text: 'Thumbnail note' },
      ],
    } })
    expect(result.ok()).toBe(true)
    await page.goto(origin)
    const preview = page.locator('.canvas-map')
    await expect(preview.locator('ellipse[fill="#447744"]')).toBeAttached()
    await expect(preview.locator('text')).toHaveText('Thumbnail note')
    await expect(preview.locator('iframe')).toHaveCount(0)
  })
})

test('refreshes nested grants even when the parent canvas version stays unchanged', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.route(origin + '/', async route => {
      const response = await route.fetch()
      const body = (await response.text()).replace('content="hosted"', 'content="authenticated"')
      await route.fulfill({ response, body })
    })
    await page.route('**/api/auth/session', route => route.fulfill({ json: {
      providers: [{ id: 'test', label: 'Test', login_url: '/login' }],
      authenticated: true,
      user: { id: 'owner', name: 'Owner', email: null },
      csrf_token: 'test-token',
    } }))
    await page.route('**/api/organizations', route => route.fulfill({ json: { organizations: [] } }))
    await page.clock.install()
    let key: string | undefined = 'granted'
    let title = board.title
    await page.route(origin + '/api/boards', route => route.fulfill({ json: [{ ...board, title, context_key: key }] }))
    const url = origin + '/api/boards/' + board.id
    let reads = 0
    let outcome: 'granted' | 'revoked' | 'failed' = 'granted'
    await page.route(url, route => {
      reads++
      if (outcome === 'failed') return route.fulfill({ status: 503 })
      return route.fulfill({ json: {
        ...board, context_key: outcome, objects: outcome === 'granted'
          ? [{ id: 'dependent', kind: 'note', x: 0, y: 0, w: 160, h: 100, text: 'Private' }] : [],
      } })
    })
    const poll = async () => {
      const response = page.waitForResponse(url)
      await page.clock.fastForward(5000)
      await response
    }
    await page.goto(origin)
    const label = page.locator('.canvas-map text')
    await expect(label).toHaveText('Private')
    title = 'Updated title'
    await page.clock.fastForward(5000)
    await expect(page.locator('.catalog-title')).toHaveText(title)

    key = 'revoked'
    outcome = 'failed'
    await poll()
    await expect(label).toHaveCount(0)
    expect(reads).toBe(2)

    // Access changed between the list and snapshot. A mismatched snapshot
    // must not restore the private label or suppress the next retry.
    outcome = 'granted'
    await poll()
    await expect(label).toHaveCount(0)
    outcome = 'revoked'
    await poll()
    await expect(label).toHaveCount(0)

    key = 'granted'
    outcome = 'granted'
    await poll()
    await expect(label).toHaveText('Private')

    // Older hosts omit the key, so every poll must recheck access.
    key = undefined
    await poll()
    outcome = 'revoked'
    await poll()
    await expect(label).toHaveCount(0)
  })
})

test('remembers the authenticated destination and imports with CSRF protection', async ({ page, request }) => {
  await withBoard(request, async (origin) => {
    await page.route(origin + '/', async route => {
      const response = await route.fetch()
      const body = (await response.text()).replace('content="hosted"', 'content="authenticated"')
      await route.fulfill({ response, body })
    })
    await page.route('**/api/auth/session', route => route.fulfill({ json: {
      providers: [{ id: 'test', label: 'Test', login_url: '/login' }],
      authenticated: true,
      user: { id: 'owner', name: 'Owner', email: null },
      csrf_token: 'test-token',
    } }))
    const organizations = [
      { id: 'design', name: 'Product team', role: 'owner' },
      { id: 'product', name: 'Product team', role: 'member' },
    ]
    await page.route('**/api/organizations', route => route.fulfill({ json: { organizations } }))
    await page.goto(origin)
    const destination = page.getByLabel('Destination organization')
    await expect(destination).toHaveValue('design')
    await expect(destination.locator('option')).toHaveText(['Organization · Product team (design)', 'Organization · Product team (product)'])
    await expect(page.locator('.catalog-context span').filter({ hasText: /^Organization · Product team \(design\)$/ })).toBeVisible()
    await destination.selectOption('product')
    await page.reload()
    await expect(destination).toHaveValue('product')
    await expect(page.locator('.catalog-context span').filter({ hasText: /^Organization · Product team \(product\)$/ })).toBeVisible()
    await page.route('**/api/publish', route => route.fulfill({ json: { review_id: 'imported' } }))
    await page.getByRole('button', { name: 'Import HTML' }).click()
    const dialog = page.getByRole('dialog', { name: 'Import HTML' })
    await expect(dialog).toContainText('Organization · Product team (product)')
    await dialog.getByLabel('HTML file').setInputFiles({ name: 'plan.html', mimeType: 'text/html', buffer: Buffer.from(html) })
    const published = page.waitForRequest('**/api/publish')
    await dialog.getByRole('button', { name: 'Import', exact: true }).click()
    const write = await published
    expect(write.headers()['x-scena-csrf']).toBe('test-token')
    expect(write.postDataJSON()).toEqual({ attempt: expect.any(String), html, title: 'plan', organization_id: 'product' })
    await expect(dialog).toHaveCount(0)

    const creates: { attempt: string, organization_id: string }[] = []
    await page.route(origin + '/api/boards', route => {
      if (route.request().method() !== 'POST') return route.continue()
      creates.push(route.request().postDataJSON())
      return route.fulfill({ status: 503 })
    })
    const create = page.getByRole('button', { name: 'New canvas' })
    await create.click()
    const alert = page.getByRole('alert').filter({ hasText: 'Canvas creation unconfirmed' })
    await expect(alert).toContainText('Product team (product)')
    await destination.selectOption('design')
    await page.getByRole('button', { name: 'Retry canvas' }).click()
    await expect(alert).toContainText('Product team (product)')
    expect(creates[0]?.organization_id).toBe('product')
    expect(creates).toEqual([creates[0], creates[0]])
    await page.getByRole('button', { name: 'Dismiss', exact: true }).click()
    await create.click()
    await expect(alert).toContainText('Product team (design)')
    expect(creates[2]?.organization_id).toBe('design')
    expect(creates[2]?.attempt).not.toBe(creates[0]?.attempt)

    organizations.splice(0, 1)
    await page.reload()
    await expect(destination).toHaveCount(0)
    await expect(page.locator('.catalog-context')).toContainText('Product team')
    organizations.splice(0, 1)
    await page.reload()
    await expect(page.getByText('Join an organization to create a canvas or import HTML.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'New canvas' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Import HTML' })).toBeDisabled()
  })
})

test('clips canvas thumbnail images to their crop and frame', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.route(origin + '/api/boards/' + board.id, route => route.fulfill({ json: {
      ...board, objects: [
        { id: 'paper', kind: 'frame', x: 0, y: 0, w: 200, h: 200 },
        { id: 'photo', kind: 'image', frame: 'paper', x: 120, y: 80, w: 100, h: 100,
          image: 'a'.repeat(64), crop: { x: .25, y: 0, w: .5, h: 1 } },
      ],
    } }))
    await page.goto(origin)
    const image = page.locator('.canvas-map g[clip-path] svg[overflow="hidden"] image')
    await expect(image).toHaveAttribute('x', '-50')
    await expect(image).toHaveAttribute('width', '200')
    await expect(page.locator('.canvas-map clipPath rect')).toHaveAttribute('width', '200')
  })
})

test('filters the authenticated catalog across tabs without changing the creation destination', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.route(origin + '/', async route => {
      const response = await route.fetch()
      await route.fulfill({ response, body: (await response.text()).replace('content="hosted"', 'content="authenticated"') })
    })
    await page.route('**/api/auth/session', route => route.fulfill({ json: {
      providers: [{ id: 'test', label: 'Test', login_url: '/login' }],
      authenticated: true,
      user: { id: 'owner', name: 'Owner', email: null },
      csrf_token: 'test-token',
    } }))
    const design = { id: 'design', name: 'Design studio' }
    const product = { id: 'product', name: 'Product team' }
    const partner = { id: 'partner', name: 'Partner organization' }
    let memberships = [{ ...design, role: 'owner' }, { ...product, role: 'member' }]
    await page.route('**/api/organizations', route => route.fulfill({ json: { organizations: memberships } }))
    const summary = { revision: 'revision', version: 1, open_threads: 1, total_threads: 1, updated_at: '2026-01-02T00:00:00Z', latest_message: 'Feedback '.repeat(20) }
    let reviews = [
      { ...summary, review: 'a', title: 'Atlas proposal', created_by_me: true, organization: design },
      { ...summary, review: 'b', title: 'Atlas feedback', organization: partner, open_threads: 0 },
      { ...summary, review: 'c', title: 'Other proposal', organization: partner },
      { ...summary, review: 'only', title: 'Only on canvas', canvas_id: board.id, created_by_me: true, organization: partner, open_threads: 0, total_threads: 0 },
    ]
    await page.route('**/api/reviews', route => route.fulfill({ json: reviews }))
    let boards = [
      { ...board, title: 'Atlas canvas', created_by_me: true, organization: partner },
      { ...board, id: 'product-canvas', title: 'Product canvas', organization: product },
    ]
    await page.route('**/api/boards', route => route.fulfill({ json: boards }))
    await page.goto(origin)
    const filter = page.getByLabel('Filter by organization')
    const destination = page.getByLabel('Destination organization')
    const titles = page.locator('.catalog-title')
    await expect(titles).toHaveCount(5)
    await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible()
    await expect(page.locator('.catalog-badges').filter({ hasText: /Design studio|Partner organization|Product team/ })).toHaveCount(0)
    await page.getByRole('button', { name: 'My items 2' }).click()
    await expect(titles).toHaveCount(2)
    await expect(filter.locator('option[value="partner"]')).toHaveText('Partner organization (1)')
    await filter.selectOption('partner')
    await expect(titles).toHaveText(['Atlas canvas'])
    await page.getByRole('button', { name: 'All items 3' }).click()
    await expect(titles).toHaveCount(3)
    await filter.selectOption('')
    await expect(filter).toHaveValue('')
    await expect(filter.locator('option[value="partner"]')).toHaveText('Partner organization (3)')
    await expect(destination.locator('option')).toHaveCount(2)
    await filter.selectOption('partner')
    await expect(destination).toHaveValue('design')
    await page.getByLabel('Sort by').selectOption('Title')
    await expect(titles).toHaveText(['Atlas canvas', 'Atlas feedback', 'Other proposal'])
    await page.getByRole('searchbox').fill('Atlas')
    await expect(titles).toHaveText(['Atlas canvas', 'Atlas feedback'])
    await page.getByLabel('Item type').selectOption('Canvas')
    await page.getByRole('button', { name: 'List view' }).click()
    await expect(titles).toHaveText(['Atlas canvas'])
    await expect(page.locator('[data-catalog]')).toHaveAttribute('data-catalog', 'list')
    await page.getByRole('button', { name: /^With comments/ }).click()
    await expect(filter).toHaveValue('partner')
    await expect(filter.locator('option[value="partner"]')).toHaveText('Partner organization (2)')
    await expect(titles).toHaveText(['Atlas feedback'])
    await page.getByRole('checkbox', { name: 'Open only' }).check()
    await expect(page.getByText('No matching items.')).toBeVisible()
    await page.getByRole('button', { name: 'Clear filters' }).click()
    await expect(filter).toHaveValue('')
    await expect(titles).toHaveCount(3)
    await page.getByRole('button', { name: /^All items/ }).click()
    await filter.selectOption('partner')
    await page.setViewportSize({ width: 360, height: 800 })
    await expect.poll(() => page.locator('.catalog').evaluate(el => el.scrollWidth)).toBe(360)
    await expect(filter).toBeVisible()
    await expect(titles).toHaveCount(3)
    await page.getByRole('button', { name: 'Import HTML' }).click()
    const dialog = page.getByRole('dialog', { name: 'Import HTML' })
    await expect(dialog).toContainText('Design studio')
    await page.getByRole('button', { name: 'Cancel' }).click()
    reviews = reviews.filter(item => item.organization.id !== 'partner')
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(titles).toHaveText(['Atlas canvas'])
    boards = boards.filter(item => item.organization.id !== 'partner')
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(titles).toHaveCount(0)
    await expect(page.getByText('No matching items.')).toBeVisible()
    await expect(filter.locator('option[value="partner"]')).toBeDisabled()
    await filter.selectOption('')
    await expect(titles).toHaveCount(2)

    memberships = []
    const duplicateName = 'A long organization name that appears on resources from multiple organizations'
    reviews = reviews.map(item => ({ ...item, organization: { ...design, name: duplicateName } }))
    boards = boards.map(item => ({ ...item, organization: { ...product, name: duplicateName } }))
    await page.reload()
    await expect(filter.locator('option[value="design"]')).toHaveText(`${duplicateName} (design) (1)`)
    await expect(filter.locator('option[value="product"]')).toHaveText(`${duplicateName} (product) (1)`)
    await expect(page.getByRole('button', { name: 'New canvas' })).toBeDisabled()
    await filter.selectOption('product')
    await expect(titles).toHaveText(['Product canvas'])
    await expect.poll(() => page.locator('.catalog').evaluate(el => el.scrollWidth)).toBe(360)

    // Long metadata must leave room for the titles and support unbroken text.
    const longTitle = 'LongTitle'.repeat(15)
    const longName = 'Organization'.repeat(10)
    reviews = reviews.map(item => ({ ...item, title: longTitle }))
    boards = boards.map(item => ({ ...item, organization: { ...item.organization, name: longName } }))
    await page.reload()
    await page.getByRole('button', { name: 'List view' }).click()
    for (const width of [360, 768, 1024]) {
      await page.setViewportSize({ width, height: 800 })
      for (const tab of ['All items', 'With comments']) {
        await page.getByRole('button', { name: new RegExp('^' + tab) }).click()
        await expect(titles).toHaveCount(tab === 'All items' ? 2 : 1)
        const minTitleWidth = width === 1024 ? 280 : 180
        await expect.poll(() => titles.evaluateAll(nodes => Math.min(...nodes.map(node => node.getBoundingClientRect().width)))).toBeGreaterThanOrEqual(minTitleWidth)
        await expect.poll(() => page.locator('.catalog').evaluate(el => el.scrollWidth)).toBe(width)
        expect(await page.locator('.catalog-title, .catalog-badges').evaluateAll(nodes =>
          nodes.every(node => node.scrollWidth <= node.clientWidth + 1))).toBe(true)
        if (tab === 'With comments') {
          await expect(page.locator('.catalog-summary')).toBeVisible()
          await expect(page.getByRole('link', { name: 'View artifact ' + longTitle })).toBeVisible()
        }
      }
    }
  })
})

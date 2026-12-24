import { expect, test } from '@playwright/test'
import type { CanvasObject } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

test('moves collaborators without repeatedly fetching the board graph', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    let snapshots = 0
    let presenceReads = 0
    page.on('request', req => {
      if (req.method() !== 'GET') return
      if (req.url() === api) snapshots++
      if (req.url() === api + '/presence') presenceReads++
    })
    await page.goto(origin + '/boards/' + board.id)
    await expect(page.getByText('Empty canvas')).toBeVisible()
    const person = page.getByRole('button', { name: 'Follow Mira' })
    async function move(x: number) {
      const response = await request.post(api + '/presence', { data: {
        session: 'mira', name: 'Mira', agent: true, x, y: 20, activity: 'Cursor at ' + x,
      } })
      expect(response.ok()).toBe(true)
      await expect(person).toContainText('Cursor at ' + x)
    }
    await move(20)
    const baseline = snapshots
    for (const x of [30, 40, 50, 60, 70]) await move(x)
    expect(snapshots).toBe(baseline)
    expect(presenceReads).toBeGreaterThanOrEqual(5)

    const note = { id: 'note', kind: 'note', x: 0, y: 0, w: 160, h: 200, text: 'Remote edit' }
    const changed = await request.post(api, { data: { version: board.version, put: [note] } })
    expect(changed.ok()).toBe(true)
    await expect(page.getByText('Remote edit')).toBeVisible()
    expect(snapshots).toBeGreaterThan(baseline)

    // The same responses follow expiration of an authenticated board session.
    for (const endpoint of [api, api + '/presence']) {
      await page.route(endpoint, route => route.request().method() === 'GET'
        ? route.fulfill({ status: 401 }) : route.continue())
    }
    const cursor = await request.post(api + '/presence', { data: { session: 'mira', x: 80, y: 20 } })
    expect(cursor.ok()).toBe(true)
    await expect(page.getByRole('alert').getByRole('heading')).toHaveText('Sign in to open this canvas.')
    await expect(page.getByText('Remote edit')).toHaveCount(0)
    await expect(person).toHaveCount(0)
  })
})

test('shares duplicate preview reads and defers offscreen previews while keeping iframe state', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const html = "<!doctype html><button onclick=\"this.textContent = 'Changed'\">Original</button>"
    async function publish(title: string, content = html, review?: string) {
      const response = await request.post(origin + '/api/publish', { data: { title, html: content, review } })
      expect(response.ok()).toBe(true)
      return (await response.json()).review_id as string
    }
    const [near, far, farther] = await Promise.all([publish('Near'), publish('Far'), publish('Farther')])
    const first: CanvasObject = { id: 'first', kind: 'artifact', review: near, x: 0, y: 0, w: 360, h: 280 }
    const seed = await request.post(api, { data: { version: board.version, put: [first, { ...first, id: 'second', x: 420 }] } })
    const { version } = await seed.json()
    const reads = new Map<string, number>()
    page.on('request', req => {
      const match = req.url().match(/\/api\/reviews\/([^/?]+)$/)
      if (req.method() === 'GET' && match?.[1]) reads.set(match[1], (reads.get(match[1]) ?? 0) + 1)
    })
    await page.setViewportSize({ width: 1280, height: 780 })
    await page.goto(origin + '/boards/' + board.id)
    const card = (id: string) => page.locator(`[data-object="${id}"]`)
    const control = (id: string, name: string) => card(id).frameLocator('iframe').getByRole('button', { name })
    await expect(control('first', 'Original')).toBeVisible()
    await expect(control('second', 'Original')).toBeVisible()
    expect(reads.get(near)).toBe(1)
    await card('first').getByRole('button', { name: 'Interact with preview' }).click()
    await control('first', 'Original').click()
    await expect(control('first', 'Changed')).toBeVisible()
    await card('first').getByRole('button', { name: 'Exit preview' }).click()

    const remote = await request.post(api, { data: { version, put: [
      { ...first, id: 'duplicate', x: 4420 },
      { ...first, id: 'far', review: far, x: 4000 },
      { ...first, id: 'farther', review: farther, x: 8000 },
    ] } })
    expect(remote.ok()).toBe(true)
    await expect(card('far')).toHaveCount(1)
    await expect(card('farther')).toHaveCount(1)
    await expect(card('duplicate')).toHaveCount(1)
    // Wait through one visible-preview poll to check that neither offscreen card polls.
    const nearReads = reads.get(near) ?? 0
    await expect.poll(() => reads.get(near), { timeout: 6500 }).toBeGreaterThan(nearReads)
    await expect(card('duplicate').locator('iframe')).toHaveCount(0)
    expect(reads.get(far)).toBeUndefined()
    expect(reads.get(farther)).toBeUndefined()

    async function camera(x: number) {
      const updated = await request.post(api + '/presence', { data: {
        session: 'guide', name: 'Guide', camera: { x, y: -100, zoom: 1 },
      } })
      expect(updated.ok()).toBe(true)
    }
    await camera(3800)
    await page.getByRole('button', { name: 'Follow Guide' }).click()
    await expect(card('far')).toBeInViewport()
    await expect(control('far', 'Original')).toBeVisible()
    await expect(control('duplicate', 'Original')).toBeVisible()
    await expect(card('first')).not.toBeInViewport()
    expect(reads.get(farther)).toBeUndefined()
    await camera(-50)
    await expect(card('first')).toBeInViewport()
    await expect(control('first', 'Changed')).toBeVisible()
    await expect(control('second', 'Original')).toBeVisible()
    await publish('Near', '<!doctype html><button>New revision</button>', near)
    await expect(control('first', 'New revision')).toBeVisible()
    await expect(control('second', 'New revision')).toBeVisible()
  })
})

test('releases canvas marks when a collaborator removes the active preview', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const published = await request.post(origin + '/api/publish', { data: { title: 'Draft', html: '<!doctype html><p>Draft</p>' } })
    const { review_id: review } = await published.json()
    const card: CanvasObject = { id: 'draft', kind: 'artifact', review, x: 0, y: 0, w: 360, h: 280 }
    const shape: CanvasObject = { id: 'box', kind: 'rect', x: 420, y: 0, w: 160, h: 120, filled: true }
    const seed = await request.post(api, { data: { version: board.version, put: [card, shape] } })
    await page.goto(origin + '/boards/' + board.id)
    const preview = page.locator('article[data-object="draft"]')
    await preview.getByRole('button', { name: 'Focus artifact' }).click()
    await expect(page.getByRole('button', { name: 'Exit focus' })).toBeVisible()

    const removed = await request.post(api, { data: { version: (await seed.json()).version, remove: [card.id] } })
    await expect(preview).toHaveCount(0)
    const mark = page.locator('g[data-object="box"]')
    await expect(mark).toHaveCSS('pointer-events', 'auto')
    await mark.click()
    await expect(page.locator('.canvas-selection[data-object="box"]')).toBeVisible()

    // Undoing the removal must not restore focus when the card is activated again.
    await request.post(api, { data: { version: (await removed.json()).version, put: [card] } })
    await preview.getByRole('button', { name: 'Interact with preview' }).click()
    await expect(preview.getByRole('button', { name: 'Exit preview' })).toBeVisible()
  })
})

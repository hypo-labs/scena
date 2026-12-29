import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'

test('filters, confirms and deletes mixed Home items, retrying only failed writes', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api'
    const published = await request.post(api + '/publish', { data: { title: 'Proposal', html: '<!doctype html><h1>Proposal</h1>' } })
    const artifact = api + '/reviews/' + (await published.json()).review_id
    const canvas = api + '/boards/' + board.id
    const writes: string[] = []
    page.on('request', req => { if (req.url().endsWith('/delete')) writes.push(req.url()) })
    await page.goto(origin)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await expect(page.getByRole('link', { name: board.title, exact: true })).toBeVisible()
    await button('Select items').click()
    await button('Select all (2)').click()
    await button('List view').click()
    await page.getByLabel('Sort by').selectOption('Title')
    await expect(page.getByText('2 selected')).toBeVisible()
    const search = page.getByRole('searchbox')
    await search.fill('Proposal')
    await expect(page.getByText('1 selected')).toBeVisible()
    await search.clear()
    await expect(button('Select ' + board.title)).toHaveAttribute('aria-pressed', 'false')
    await button('Select ' + board.title).click()
    await button('Delete selected items').click()
    const dialog = page.getByRole('dialog', { name: 'Delete 2 items?' })
    await expect(dialog).toContainText('Proposal')
    await expect(dialog).toContainText(board.title)
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByText('2 selected')).toBeVisible()
    expect(writes).toEqual([])

    await page.route(artifact + '/delete', route => route.fulfill({ status: 503 }), { times: 1 })
    await button('Delete selected items').click()
    await button('Delete 2 items').click()
    await expect(page.getByRole('alert')).toContainText('Confirmed 1 of 2')
    await expect(page.getByText('1 selected')).toBeVisible()
    expect((await request.get(canvas)).status()).toBe(404)
    await button('Delete selected items').click()
    await button('Delete 1 artifact').click()
    await expect(page.getByText('No items yet')).toBeVisible()
    await expect(page.getByRole('status').filter({ hasText: 'Deleted 1 item.' })).toBeVisible()
    expect((await request.get(artifact)).status()).toBe(404)
    expect(writes).toEqual([canvas + '/delete', artifact + '/delete', artifact + '/delete'])
  })
})

test('revalidates permissions on poll while confirming a filtered selection', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    let permitted = true
    await page.route('**/api/boards', route => route.fulfill({ json: [
      { ...board, can_delete: permitted },
      { ...board, id: 'readonly', title: 'Shared', can_delete: false },
    ] }))
    await page.goto(origin)
    await page.getByRole('button', { name: 'Select items' }).click()
    await expect(page.getByRole('button', { name: 'Select Shared' })).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Select ' + board.title })).toHaveAccessibleDescription(/Canvas, Updated/)
    await page.getByRole('button', { name: 'Select all (1)' }).click()
    await page.getByRole('button', { name: 'Delete selected items' }).click()
    permitted = false
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await expect(page.getByRole('button', { name: 'Delete 1 canvas' })).toBeDisabled()
    await page.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(page.getByText('0 selected')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Select items' })).toBeDisabled()
  })
})

test.describe('touch selection', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 360, height: 760 } })

  test('allows native scrolling over previews', async ({ page, request }) => {
    await withBoard(request, async origin => {
      for (let i = 0; i < 3; i++) await request.post(origin + '/api/boards', { data: { title: 'More ' + i } })
      await page.goto(origin)
      await page.getByLabel('Sort by').selectOption('Title')
      const first = page.locator('.catalog-sheet').first()
      const box = await first.boundingBox()
      if (!box) throw Error('Missing first preview')
      const point = { x: box.x + 40, y: box.y + 100 }
      const session = await page.context().newCDPSession(page)
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...point, y: point.y - 90 }] })
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect.poll(() => page.locator('.catalog').evaluate(node => node.scrollTop)).toBeGreaterThan(0)
      await expect(page.getByRole('button', { name: 'Select items' })).toHaveAttribute('aria-pressed', 'false')
    })
  })

  test('consumes a stationary hold and preserves normal taps', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      await page.goto(origin)
      const first = page.locator('.catalog-sheet').first()
      const box = await first.boundingBox()
      if (!box) throw Error('Missing first preview')
      const point = { x: box.x + 40, y: box.y + 100 }
      const session = await page.context().newCDPSession(page)
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
      await expect(page.getByText('1 selected')).toBeVisible()
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(page.getByRole('button', { name: 'Select ' + board.title })).toHaveAttribute('aria-pressed', 'true')
      expect(await first.boundingBox()).toEqual(box)
      await expect(page.getByRole('region', { name: 'Selection actions' })).toBeInViewport({ ratio: 1 })
      await page.getByRole('button', { name: 'Cancel selection' }).tap()
      await page.touchscreen.tap(point.x, point.y)
      await expect(page).toHaveURL(origin + '/boards/' + board.id)
    })
  })
})

test('sends the session CSRF token and stops after the first expired write', async ({ page, request }) => {
  await withBoard(request, async origin => {
    await request.post(origin + '/api/boards', { data: { title: 'Another canvas' } })
    await page.route(origin + '/', async route => {
      const response = await route.fetch()
      const body = (await response.text()).replace('content="hosted"', 'content="authenticated"')
      await route.fulfill({ response, body })
    })
    const tokens: (string | undefined)[] = []
    await page.route('**/api/auth/session', route => route.fulfill({ json: {
      providers: [{ id: 'test', label: 'Test', login_url: '/login' }],
      authenticated: tokens.length === 0,
      user: { id: 'owner', name: 'Owner', email: null },
      csrf_token: 'test-token',
    } }))
    await page.route('**/api/organizations', route => route.fulfill({ json: { organizations: [] } }))
    await page.route('**/api/boards/*/delete', route => {
      tokens.push(route.request().headers()['x-scena-csrf'])
      return route.fulfill({ status: 401 })
    })
    await page.goto(origin)
    await page.getByRole('button', { name: 'Select items' }).click()
    await page.getByRole('button', { name: 'Select all (2)' }).click()
    await page.getByRole('button', { name: 'Delete selected items' }).click()
    await page.getByRole('button', { name: 'Delete 2 canvases' }).click()
    await expect(page.getByRole('heading', { name: 'Sign in to Scena' })).toBeVisible()
    expect(tokens).toEqual(['test-token'])
  })
})

test('refreshes after a lost response and never retries a committed delete', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    let writes = 0
    await page.route('**/api/boards/*/delete', async route => {
      writes++
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      await route.abort()
    })
    await page.goto(origin)
    await page.getByRole('button', { name: 'Select items' }).click()
    await page.getByRole('button', { name: 'Select ' + board.title }).click()
    await page.getByRole('button', { name: 'Delete selected items' }).click()
    await page.getByRole('button', { name: 'Delete 1 canvas' }).click()
    await expect(page.getByRole('alert')).toContainText('Confirmed 0 of 1')
    await expect(page.getByText('0 selected')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Delete selected items' })).toBeDisabled()
    await expect(page.getByText('No items yet')).toBeVisible()
    expect(writes).toBe(1)
  })
})

test('cancels pen holds on movement or lost capture and prunes picks across tabs', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.clock.install()
    await page.goto(origin)
    const link = page.getByRole('link', { name: board.title, exact: true })
    const pen = { pointerType: 'pen', pointerId: 9, isPrimary: true, button: 0, clientX: 10, clientY: 20 }
    const toggle = page.getByRole('button', { name: 'Select items' })
    for (const type of ['pointermove', 'lostpointercapture', 'pointercancel']) {
      await link.dispatchEvent('pointerdown', pen)
      await link.dispatchEvent(type, { ...pen, clientX: 19 })
      await page.clock.fastForward(500)
      await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    }
    await link.dispatchEvent('pointerdown', pen)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await page.clock.fastForward(500)
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await link.dispatchEvent('pointerdown', pen)
    await page.clock.fastForward(500)
    await expect(page.getByText('1 selected')).toBeVisible()
    await page.getByRole('button', { name: /^With comments/ }).click()
    await expect(page.getByText('0 selected')).toBeVisible()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  })
})

for (const outcome of ['retry', 'committed', 'renamed', 'denied', 'filtered'] as const) {
  test(`reconciles an uncertain deletion after a failed refresh (${outcome})`, async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      let writes = 0
      let failed = false
      await page.route('**/api/boards', async route => {
        if (failed) await route.fulfill({ status: 503 })
        else if (writes && (outcome === 'renamed' || outcome === 'denied')) {
          await route.fulfill({ json: [{ ...board, title: outcome === 'renamed' ? 'Renamed' : board.title, can_delete: outcome !== 'denied' }] })
        } else await route.continue()
      })
      await page.route('**/api/boards/*/delete', async route => {
        writes++
        if (writes > 1) return route.continue()
        failed = true
        if (outcome === 'committed') {
          expect((await route.fetch()).ok()).toBe(true)
          await route.abort()
        } else await route.fulfill({ status: 503 })
      })
      await page.goto(origin)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('Select items').click()
      await button('Select ' + board.title).click()
      await button('Delete selected items').click()
      await button('Delete 1 canvas').click()
      await expect(page.getByRole('alert')).toContainText('Confirmed 0 of 1')
      await expect(page.getByText('Could not load canvases.')).toBeVisible()
      await expect(button('Select ' + board.title)).toBeDisabled()
      await expect(button('Delete selected items')).toBeDisabled()
      if (outcome === 'filtered') {
        const search = page.getByRole('searchbox')
        await search.fill('different')
        await search.clear()
      }
      failed = false
      await button('Try again').click()
      await expect(page.getByText('Could not load canvases.')).toHaveCount(0)
      expect(writes).toBe(1)
      if (outcome === 'retry') {
        await expect(page.getByText('1 selected')).toBeVisible()
        await button('Delete selected items').click()
        await button('Delete 1 canvas').click()
        await expect(page.getByText('Deleted 1 item.')).toBeVisible()
        expect(writes).toBe(2)
      } else {
        await expect(page.getByText('0 selected')).toBeVisible()
        await expect(button('Delete selected items')).toBeDisabled()
        if (outcome === 'committed') await expect(page.getByText('No items yet')).toBeVisible()
      }
    })
  })
}

for (const action of ['Select Proposal', 'Select all (1)']) {
  test(`discards deferred retries after ${action}`, async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const published = await request.post(origin + '/api/publish', { data: { title: 'Proposal', html: '<!doctype html><h1>Proposal</h1>' } })
      expect(published.ok()).toBe(true)
      const artifact = origin + '/api/reviews/' + (await published.json()).review_id
      const canvas = origin + '/api/boards/' + board.id
      let failed = false
      const writes: string[] = []
      page.on('request', req => { if (req.url().endsWith('/delete')) writes.push(req.url()) })
      await page.route('**/api/boards', route => failed ? route.fulfill({ status: 503 }) : route.continue())
      await page.route(canvas + '/delete', route => {
        failed = true
        return route.fulfill({ status: 503 })
      })
      await page.goto(origin)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('Select items').click()
      await button('Select ' + board.title).click()
      await button('Delete selected items').click()
      await button('Delete 1 canvas').click()
      await expect(page.getByRole('alert')).toContainText('Confirmed 0 of 1')
      await expect(button('Select ' + board.title)).toBeDisabled()
      await button(action).click()
      await expect(page.getByText('1 selected')).toBeVisible()
      failed = false
      await button('Try again').click()
      await expect(button('Select ' + board.title)).toBeEnabled()
      await expect(button('Select ' + board.title)).toHaveAttribute('aria-pressed', 'false')
      await expect(button('Select Proposal')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText('1 selected')).toBeVisible()
      await button('Delete selected items').click()
      await button('Delete 1 artifact').click()
      await expect(page.getByText('Deleted 1 item.')).toBeVisible()
      expect(writes).toEqual([canvas + '/delete', artifact + '/delete'])
      expect((await request.get(canvas)).ok()).toBe(true)
    })
  })
}

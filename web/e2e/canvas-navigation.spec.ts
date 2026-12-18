import { expect, test } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { withBoard } from './canvas-fixture'

function placement(board: string) {
  return { id: 'nested', kind: 'canvas', board, x: 0, y: 0, w: 420, h: 320 }
}

async function hierarchy(request: APIRequestContext, origin: string, parent: string) {
  const api = origin + '/api/boards'
  const create = async (title: string, child?: string) => {
    const res = await request.post(api, { data: { title, objects: child ? [placement(child)] : [] } })
    expect(res.ok()).toBe(true)
    return (await res.json()).id as string
  }
  const leaf = await create('Spacing')
  const child = await create('Mobile layouts', leaf)
  const seed = await request.post(api + '/' + parent, { data: { version: 1, put: [placement(child)] } })
  expect(seed.ok()).toBe(true)
  return { child, leaf }
}

test('keeps only the current editor and restores the exact view through browser history', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const { child, leaf } = await hierarchy(request, origin, parent.id)
    const url = (id: string) => origin + '/boards/' + id
    const leaves: string[] = []
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().endsWith('/presence') && req.postDataJSON().leave) leaves.push(req.url())
    })
    await page.goto(url(parent.id))
    const card = page.locator('article[data-kind="canvas"]')
    await card.click()
    await page.keyboard.press('=')
    await expect(page.getByRole('group', { name: 'View controls' })).toContainText('125%')
    await expect.poll(async () => (await card.boundingBox())?.width).toBeCloseTo(525, 0)
    const zoomed = (await card.boundingBox())!
    await page.mouse.wheel(60, 0)
    await expect.poll(async () => (await card.boundingBox())?.x).toBeCloseTo(zoomed.x - 60, 0)
    const original = await card.boundingBox()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(url(child))
    await expect(page.getByRole('heading', { name: 'Mobile layouts' })).toBeVisible()
    await expect.poll(() => leaves).toContain(origin + '/api/boards/' + parent.id + '/presence')
    await card.dblclick()
    await expect(page).toHaveURL(url(leaf))
    await expect(page.getByRole('heading', { name: 'Spacing' })).toBeVisible()
    await expect(page.locator('.canvas-stage')).toHaveCount(1)
    await expect(card).toHaveCount(0)
    await expect.poll(() => leaves).toContain(origin + '/api/boards/' + child + '/presence')
    await page.goBack()
    await expect(page).toHaveURL(url(child))
    await page.goBack()
    await expect(page).toHaveURL(url(parent.id))
    await expect(card).toHaveAttribute('data-selected', 'true')
    expect(await card.boundingBox()).toEqual(original)
    await page.goForward()
    await expect(page.getByRole('heading', { name: 'Mobile layouts' })).toBeVisible()
    await page.getByRole('button', { name: 'Back to Canvas QA' }).click()
    await expect(card).toHaveAttribute('data-selected', 'true')
    expect(await card.boundingBox()).toEqual(original)
    expect(page.context().pages()).toHaveLength(1)
  })
})

test.describe('touch navigation', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 744, height: 995 } })
  test('jumps across levels after a reload without retaining the path on direct links', async ({ page, request }) => {
    await withBoard(request, async (origin, parent) => {
      const { leaf } = await hierarchy(request, origin, parent.id)
      await page.goto(origin + '/boards/' + parent.id)
      const open = page.getByRole('button', { name: 'Open canvas' })
      await open.tap()
      await expect(page.getByRole('heading', { name: 'Mobile layouts' })).toBeVisible()
      await open.tap()
      await expect(page).toHaveURL(origin + '/boards/' + leaf)
      await page.reload()
      await expect(page.getByRole('heading', { name: 'Spacing' })).toBeVisible()
      await page.setViewportSize({ width: 390, height: 844 })
      const levels = page.getByRole('button', { name: 'Canvas levels' })
      await levels.tap()
      const panel = page.getByRole('dialog', { name: 'Canvas levels' })
      await expect(panel.locator('[aria-current="page"]')).toContainText('Spacing')
      await expect(panel.getByRole('button', { name: 'Mobile layouts' })).toBeInViewport()
      await panel.getByRole('button', { name: 'Canvas QA' }).tap()
      await expect(page).toHaveURL(origin + '/boards/' + parent.id)
      await expect(levels).toHaveCount(0)
      await page.goto(origin + '/boards/' + leaf)
      await expect(page.getByRole('heading', { name: 'Spacing' })).toBeVisible()
      await expect(levels).toHaveCount(0)
      expect(page.context().pages()).toHaveLength(1)
    })
  })
})

test('waits for an edit before leaving and keeps a way back from a denied canvas', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const { child } = await hierarchy(request, origin, parent.id)
    const api = origin + '/api/boards/'
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(api + parent.id, async route => {
      if (route.request().method() === 'POST') await held
      await route.continue()
    })
    await page.route(api + child, route => route.fulfill({ status: 403 }))
    const root = origin + '/boards/' + parent.id
    await page.goto(root)
    await page.locator('article[data-kind="canvas"]').click()
    const write = page.waitForRequest(req => req.url() === api + parent.id && req.method() === 'POST')
    await page.keyboard.press('ArrowRight')
    await write
    try {
      await page.getByRole('button', { name: 'Open canvas' }).click()
      await expect(page).toHaveURL(root)
      await expect(page.locator('article[data-kind="canvas"]')).toBeVisible()
    } finally {
      release()
    }
    await expect(page.getByRole('heading', { name: 'This board is unavailable.' })).toBeVisible()
    await page.getByRole('button', { name: 'Back to Canvas QA' }).click()
    await expect(page).toHaveURL(root)
    await expect(page.getByRole('button', { name: 'Open canvas' })).toBeVisible()
    const snapshot = await (await request.get(api + parent.id)).json()
    expect(snapshot.objects[0].x).toBe(1)
  })
})

test('keeps local launcher credentials scoped to the board when navigating', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const { child } = await hierarchy(request, origin, parent.id)
    const url = origin + '/boards/' + parent.id
    await page.route(url, async route => {
      const response = await route.fetch()
      const body = (await response.text()).replace('name="scena-access" content="hosted"', 'name="scena-access" content="local"')
      await route.fulfill({ response, body })
    })
    const credential = 'b'.repeat(64)
    const visits: string[] = []
    page.on('request', req => {
      if (req.method() !== 'GET') return
      const board = [parent.id, child].find(id => req.url() === origin + '/api/boards/' + id)
      if (!board) return
      expect(req.headers().authorization).toBe(board === parent.id ? 'Bearer ' + credential : undefined)
      if (visits.at(-1) !== board) visits.push(board)
    })
    await page.goto(url + '#' + credential)
    await page.getByRole('button', { name: 'Open canvas' }).click()
    await expect(page).toHaveURL(origin + '/boards/' + child)
    await page.getByRole('button', { name: 'Back to Canvas QA' }).click()
    await expect(page.getByRole('heading', { name: 'Canvas QA' })).toBeVisible()
    expect(visits).toEqual([parent.id, child, parent.id])
  })
})

for (const direction of ['Back', 'Forward']) test(`keeps an in-flight child edit alive through native ${direction}`, async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const { child, leaf: leafId } = await hierarchy(request, origin, parent.id)
    const api = origin + '/api/boards/' + child
    const root = origin + '/boards/' + parent.id
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(api, async route => {
      if (route.request().method() === 'POST') await held
      await route.continue()
    })
    await page.goto(root)
    await page.getByRole('button', { name: 'Open canvas' }).click()
    const title = page.getByRole('heading', { name: 'Mobile layouts' })
    await expect(title).toBeVisible()
    await page.getByRole('button', { name: 'Open canvas' }).click()
    const leaf = page.getByRole('heading', { name: 'Spacing' })
    await expect(leaf).toBeVisible()
    await page.goBack()
    await expect(title).toBeVisible()
    await page.locator('article[data-kind="canvas"]').click()
    const write = page.waitForRequest(req => req.url() === api && req.method() === 'POST')
    await page.keyboard.press('ArrowRight')
    await write
    try {
      if (direction === 'Back') await page.goBack()
      else await page.goForward()
      await expect(title).toBeVisible()
    } finally {
      release()
    }
    await expect(page).toHaveURL(direction === 'Back' ? root : origin + '/boards/' + leafId)
    const top = page.getByRole('heading', { name: 'Canvas QA' })
    await expect(direction === 'Back' ? top : leaf).toBeVisible()
    const snapshot = await (await request.get(api)).json()
    expect(snapshot.objects[0].x).toBe(1)
    const reverse = () => direction === 'Back' ? page.goForward() : page.goBack()
    await reverse()
    await expect(title).toBeVisible()
    await reverse()
    await expect(direction === 'Back' ? leaf : top).toBeVisible()
  })
})

test('keeps a dismissed selection comment with its canvas, even when object IDs repeat', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    await hierarchy(request, origin, parent.id)
    await page.goto(origin + '/boards/' + parent.id)
    const card = page.locator('article[data-kind="canvas"]')
    const comment = page.getByRole('button', { name: 'Comment on selection' })
    const input = page.getByRole('textbox', { name: 'Comment', exact: true })
    const close = page.getByRole('button', { name: 'Close thread', exact: true })
    await card.click()
    await comment.click()
    await input.fill('Check the overview')
    await close.click()
    await page.getByRole('button', { name: 'Open canvas' }).click()
    await expect(page.getByRole('heading', { name: 'Mobile layouts' })).toBeVisible()
    await card.click()
    await comment.click()
    await expect(input).toHaveValue('')
    await close.click()
    await page.getByRole('button', { name: 'Back to Canvas QA' }).click()
    await expect(page.getByRole('heading', { name: 'Canvas QA' })).toBeVisible()
    await card.click()
    await comment.click()
    await expect(input).toHaveValue('Check the overview')
    const saved = page.waitForResponse(res => res.request().method() === 'POST' &&
      res.url() === origin + '/api/boards/' + parent.id && res.ok())
    await page.getByRole('button', { name: 'Post comment' }).click()
    await saved
    await page.reload()
    await card.click()
    await comment.click()
    await expect(input).toHaveValue('')
  })
})

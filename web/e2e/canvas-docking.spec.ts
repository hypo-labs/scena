import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { chooseTool, withBoard } from './canvas-fixture'

async function center(page: Page, id: string) {
  const box = await page.locator(`[data-object="${id}"]`).first().boundingBox()
  if (!box) throw Error('Missing object ' + id)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test('docks arrows to shapes and reconnects an end by dragging its handle', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const objects = async () => (await (await request.get(api)).json()).objects as Record<string, unknown>[]
    const shape = { y: 120, w: 160, h: 100 }
    const seed = await request.post(api, { data: { version: board.version, put: [
      { ...shape, id: 'box', kind: 'rect', x: 80 }, { ...shape, id: 'oval', kind: 'ellipse', x: 520 },
      { ...shape, id: 'memo', kind: 'note', text: 'Memo', x: 300, y: 360 },
    ] } })
    expect(seed.ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const box = await center(page, 'box')
    const oval = await center(page, 'oval')

    await chooseTool(page, 'Arrow')
    await page.mouse.move(box.x, box.y)
    await page.mouse.down()
    await page.mouse.move(oval.x, oval.y, { steps: 8 })
    await expect(page.locator('.canvas-bind-hint[data-kind="ellipse"]')).toBeVisible()
    await page.mouse.up()
    await expect.poll(objects).toContainEqual(expect.objectContaining({ kind: 'arrow', from: 'box', to: 'oval' }))
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Select', exact: true })).toHaveAttribute('aria-pressed', 'true')

    const handle = page.locator('[data-endpoint="end"]')
    await expect(handle).toHaveAttribute('data-bound', '')
    const end = await handle.boundingBox()
    if (!end) throw Error('Missing arrow handle')
    const memo = await center(page, 'memo')
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2)
    await page.mouse.down()
    await page.mouse.move(memo.x, memo.y, { steps: 8 })
    await page.mouse.up()
    await expect.poll(objects).toContainEqual(expect.objectContaining({ kind: 'arrow', from: 'box', to: 'memo' }))

    // Moving a docked shape keeps the arrow attached.
    await page.mouse.click(memo.x, memo.y)
    await page.mouse.move(memo.x, memo.y)
    await page.mouse.down()
    await page.mouse.move(memo.x + 120, memo.y + 40, { steps: 6 })
    await page.mouse.up()
    await expect.poll(objects).toContainEqual(expect.objectContaining({ kind: 'arrow', from: 'box', to: 'memo' }))
  })
})

test('connects HTML cards by their centers and keeps arrow docking near their borders', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const objects = async () => (await (await request.get(api)).json()).objects as Record<string, unknown>[]
    const cards = []
    for (const [index, id] of ['first', 'second', 'third'].entries()) {
      const response = await request.post(origin + '/api/publish', { data: { html: '<!doctype html><h1>' + id + '</h1>' } })
      expect(response.ok()).toBe(true)
      const { review_id: review } = await response.json()
      cards.push({ id, review, kind: 'artifact', x: index * 380, y: 0, w: 300, h: 220 })
    }
    expect((await request.post(api, { data: { version: board.version, put: cards } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    await expect(page.locator('article[data-object="third"]')).toBeVisible()
    const first = await center(page, 'first')
    const second = await center(page, 'second')
    const third = await center(page, 'third')
    await chooseTool(page, 'Connect objects')
    await page.mouse.click(first.x, first.y)
    await expect(page.getByText('Choose an object to connect')).toBeVisible()
    await page.mouse.click(second.x, second.y)
    await expect.poll(objects).toContainEqual(expect.objectContaining({ kind: 'connection', from: 'first', to: 'second' }))

    await chooseTool(page, 'Connect objects')
    await page.mouse.move(second.x, second.y)
    await page.mouse.down()
    await page.mouse.move(third.x, third.y, { steps: 8 })
    await expect(page.locator('.canvas-bind-hint[data-kind="artifact"]')).toHaveCount(2)
    await page.mouse.up()
    await expect.poll(objects).toContainEqual(expect.objectContaining({ kind: 'connection', from: 'second', to: 'third' }))

    await page.getByRole('button', { name: 'Select', exact: true }).click()
    const handle = await page.locator('[data-endpoint="end"]').boundingBox()
    if (!handle) throw Error('Missing connector handle')
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(first.x, first.y, { steps: 8 })
    await page.mouse.up()
    await expect.poll(objects).toContainEqual(expect.objectContaining({ kind: 'connection', from: 'second', to: 'first' }))

    await chooseTool(page, 'Arrow')
    await page.mouse.move(first.x, first.y)
    await page.mouse.down()
    await page.mouse.move(second.x, second.y, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await objects()).find(item => item.kind === 'arrow')).toBeDefined()
    const arrow = (await objects()).find(item => item.kind === 'arrow')
    expect(arrow?.from).toBeUndefined()
    expect(arrow?.to).toBeUndefined()

    const firstCard = (await page.locator('article[data-object="first"]').boundingBox())!
    const secondCard = (await page.locator('article[data-object="second"]').boundingBox())!
    await chooseTool(page, 'Arrow')
    await page.mouse.move(firstCard.x + firstCard.width - 2, first.y)
    await page.mouse.down()
    await page.mouse.move(secondCard.x + 2, second.y, { steps: 8 })
    await page.mouse.up()
    await expect.poll(objects).toContainEqual(expect.objectContaining({ kind: 'arrow', from: 'first', to: 'second' }))
  })
})

test('types a label inside a shape and grows the shape to fit it', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const objects = async () => (await (await request.get(api)).json()).objects as Record<string, unknown>[]
    await page.goto(origin + '/boards/' + board.id)
    await chooseTool(page, 'Diamond')
    await page.mouse.click(400, 300)
    await expect.poll(objects).toMatchObject([{ kind: 'diamond', w: 160, h: 100 }])
    await page.keyboard.press('Enter')
    const editor = page.getByRole('textbox', { name: 'Edit shape label' })
    await expect(editor).toBeFocused()
    await editor.pressSequentially('Decide\nwhether the\nrelease\nships')
    await editor.press('Escape')
    await expect(editor).toBeHidden()
    await expect(page.locator('.canvas-shape-label')).toContainText('release')
    await expect.poll(async () => (await objects())[0]).toMatchObject({ kind: 'diamond', text: 'Decide\nwhether the\nrelease\nships' })
    expect((await objects())[0]!.h).toBeGreaterThan(100)

    await page.getByRole('button', { name: 'Select', exact: true }).click()
    const label = await page.locator('.canvas-shape-label').boundingBox()
    if (!label) throw Error('Missing shape label')
    await page.mouse.dblclick(label.x + label.width / 2, label.y + 12)
    await page.getByRole('textbox', { name: 'Edit shape label' }).press('Shift+Escape')
    await expect.poll(async () => (await objects())[0]!.text).toBe('Decide\nwhether the\nrelease\nships')
  })
})

for (const [kind, ratio] of [['ellipse', .7], ['diamond', .5]] as const) {
  test(`keeps wrapped text inside the ${kind} outline`, async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const api = origin + '/api/boards/' + board.id
      const shape = { id: 'shape', kind, x: 0, y: 0, w: 160, h: 100 }
      expect((await request.post(api, { data: { version: board.version, put: [shape] } })).ok()).toBe(true)
      await page.goto(origin + '/boards/' + board.id)
      const mark = page.locator('[data-object="shape"]').first()
      await expect(mark).toBeVisible()
      const point = await center(page, 'shape')
      await page.mouse.click(point.x, point.y)
      await page.keyboard.press('Enter')
      const editor = page.getByRole('textbox', { name: 'Edit shape label' })
      const label = 'A long label wraps into several lines within the shape.'
      await editor.fill(label)
      const fontSize = await editor.evaluate(node => getComputedStyle(node).fontSize)
      await expect.poll(() => editor.evaluate(node => {
        const field = node as HTMLTextAreaElement
        return field.scrollHeight - field.clientHeight
      })).toBeLessThanOrEqual(1)
      expect(await editor.evaluate(node => node.clientWidth)).toBeCloseTo(shape.w * ratio, 0)
      await editor.press('Escape')
      const rendered = page.locator('.canvas-shape-label > div')
      await expect(rendered).toHaveText(label)
      await expect(rendered).toHaveCSS('font-size', fontSize)
      const dimensions = await rendered.evaluate(node => ({
        width: node.clientWidth, height: node.clientHeight, scrollHeight: node.scrollHeight,
        innerHeight: node.parentElement!.clientHeight * (node.parentElement!.dataset.kind === 'ellipse' ? .7 : .5),
      }))
      expect(dimensions.width).toBeCloseTo(shape.w * ratio, 0)
      expect(dimensions.height).toBeLessThanOrEqual(dimensions.innerHeight + 1)
      expect(dimensions.scrollHeight).toBeLessThanOrEqual(dimensions.height + 1)
      await expect.poll(async () => (await (await request.get(api)).json()).objects[0].h).toBeGreaterThan(shape.h)
    })
  })
}

test.describe('existing shape labels on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('fits older labels and exposes overflowing text to a viewer without changing shape data', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const api = origin + '/api/boards/' + board.id
      const shapes = [
        { id: 'ellipse', kind: 'ellipse', x: 0, y: 0, w: 160, h: 120, font_size: 16, text: '000000000000\n000000000000\n000000000000' },
        { id: 'diamond', kind: 'diamond', x: 180, y: 0, w: 160, h: 116, font_size: 16, text: '000000000\n000000000' },
        { id: 'overflow', kind: 'diamond', x: 0, y: 170, w: 160, h: 120, font_size: 16, text: 'A long label with many words. '.repeat(12).trim() },
        { id: 'tiny', kind: 'diamond', x: 180, y: 170, w: 32, h: 28, font_size: 16, text: 'Tiny shape with a label' },
      ]
      expect((await request.post(api, { data: { version: board.version, put: shapes } })).ok()).toBe(true)
      const read = async () => (await request.get(api)).json()
      const before = await read()
      await page.route(api, route => route.request().method() === 'GET'
        ? route.fulfill({ json: { ...before, role: 'viewer' } }) : route.continue())
      await page.goto(origin + '/boards/' + board.id)
      const labels = page.locator('.canvas-shape-label > div')
      await expect(labels).toHaveCount(shapes.length)
      await page.evaluate(() => document.fonts.ready.then(() => {}))
      for (const index of [0, 1]) {
        const label = labels.nth(index)
        await expect.poll(() => label.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(0)
        const fontSize = await label.evaluate(node => parseFloat(getComputedStyle(node).fontSize))
        expect(fontSize).toBeGreaterThanOrEqual(12)
        expect(fontSize).toBeLessThan(16)
        await expect(label).not.toHaveAttribute('data-overflow')
      }
      const overflow = labels.nth(2)
      await expect(overflow).toHaveAttribute('data-overflow', 'clamped')
      await expect(overflow).toHaveCSS('font-size', '12px')
      expect(await overflow.evaluate(node => parseInt(getComputedStyle(node).webkitLineClamp))).toBeGreaterThan(0)
      await expect(labels.nth(3)).toHaveAttribute('data-overflow', 'marker')
      expect(await labels.nth(3).evaluate(node => getComputedStyle(node, '::before').content)).toBe('"…"')

      const mark = page.locator('g[data-object="overflow"]')
      await expect(mark.locator('title')).toHaveText(shapes[2]!.text)
      await expect(mark).toHaveAttribute('aria-label', 'diamond, ' + shapes[2]!.text)
      const point = await center(page, 'overflow')
      await page.touchscreen.tap(point.x, point.y)
      const toolbar = page.getByRole('group', { name: 'Selection tools' })
      await expect(toolbar.getByRole('button')).toHaveCount(1)
      await toolbar.getByRole('button', { name: 'Read label' }).tap()
      const popup = page.getByRole('dialog', { name: 'Shape label' })
      await expect(popup).toBeInViewport()
      await expect(popup.locator('p')).toHaveText(shapes[2]!.text)
      const after = await read()
      expect(after.objects).toEqual(before.objects)
      expect(after.version).toBe(before.version)
    })
  })
})

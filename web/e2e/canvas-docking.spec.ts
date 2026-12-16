import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { withBoard } from './canvas-fixture'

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

    await page.getByRole('button', { name: 'Arrow', exact: true }).click()
    await page.mouse.move(box.x, box.y)
    await page.mouse.down()
    await page.mouse.move(oval.x, oval.y, { steps: 8 })
    await expect(page.locator('.canvas-bind-hint[data-kind="ellipse"]')).toBeVisible()
    await page.mouse.up()
    await expect.poll(objects).toContainEqual(expect.objectContaining({ kind: 'arrow', from: 'box', to: 'oval' }))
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

test('types a label inside a shape and grows the shape to fit it', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const objects = async () => (await (await request.get(api)).json()).objects as Record<string, unknown>[]
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Diamond', exact: true }).click()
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

    const label = await page.locator('.canvas-shape-label').boundingBox()
    if (!label) throw Error('Missing shape label')
    await page.mouse.dblclick(label.x + label.width / 2, label.y + 12)
    await page.getByRole('textbox', { name: 'Edit shape label' }).press('Shift+Escape')
    await expect.poll(async () => (await objects())[0]!.text).toBe('Decide\nwhether the\nrelease\nships')
  })
})

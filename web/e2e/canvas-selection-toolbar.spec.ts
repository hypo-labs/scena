import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { chooseTool, withBoard } from './canvas-fixture'

async function bounds(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw Error('Canvas element has no bounds')
  return box
}

async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 6 })
  await page.mouse.up()
}

test('shows the toolbar beside new objects and follows drag, zoom and pan', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 1120, height: 760 })
    await page.goto(origin + '/boards/' + board.id)
    const toolbar = page.getByRole('group', { name: 'Selection tools' })
    const workspace = page.getByRole('main', { name: 'Canvas workspace' })
    const shape = page.locator('.canvas-selection')
    const tool = (name: string) => page.getByRole('button', { name, exact: true })
    const centeredAbove = async () => {
      const bar = await bounds(toolbar)
      const object = await bounds(shape)
      expect(bar.x + bar.width / 2).toBeCloseTo(object.x + object.width / 2, 0)
      const gap = object.y - (bar.y + bar.height)
      expect(gap).toBeGreaterThan(4)
      expect(gap).toBeLessThanOrEqual(10)
      return bar
    }

    await tool('Rectangle').click()
    await drag(page, 360, 320, 160, 100)
    await tool('Select').click()
    await expect(toolbar).toBeVisible()
    const initial = await centeredAbove()
    expect(initial.height).toBeLessThanOrEqual(46)
    await toolbar.getByRole('button', { name: 'Style' }).click()
    const inspector = page.getByRole('region', { name: 'Selection inspector' })
    const stroke = inspector.getByRole('combobox', { name: 'Stroke width' })
    expect((await bounds(stroke)).width).toBeLessThanOrEqual(40)
    await stroke.selectOption('1')
    await expect(inspector.locator('svg[viewBox="0 0 18 10"] path')).toHaveAttribute('stroke-width', '1')
    await stroke.selectOption('2.5')
    await expect(inspector.getByLabel('Color', { exact: true })).toBeVisible()
    await inspector.getByRole('button', { name: 'Close inspector' }).click()
    const comment = toolbar.getByRole('button', { name: 'Comment on selection' })
    await expect(comment).toHaveAttribute('title', 'Comment on selection')
    await expect(comment).toHaveText('')
    await expect(comment.locator('svg.lucide-message-square-plus')).toHaveCount(1)
    await expect(toolbar.getByRole('button', { name: 'Send to agent' })).toHaveCount(0)
    await expect(tool('Zoom to selection')).toHaveCount(0)
    await expect(tool('Attach screenshot')).toHaveCount(0)
    await expect(tool('Comment area')).toBeVisible()
    await expect(tool('Recent requests')).toHaveCount(0)

    await tool('Select').click()
    await page.mouse.move(415, 370)
    await page.mouse.down()
    await page.mouse.move(500, 398, { steps: 6 })
    expect((await centeredAbove()).x - initial.x).toBeCloseTo(85, 0)
    await page.mouse.up()

    const beforeZoom = await bounds(shape)
    await tool('Zoom in').click()
    expect((await centeredAbove()).width).toBeCloseTo(initial.width, 0)
    const box = await bounds(shape)
    expect(box.width / beforeZoom.width).toBeCloseTo(1.25)

    await tool('Pan').click()
    const stage = await bounds(workspace)
    await drag(page, 800, 450, -box.x + 20, stage.y - box.y - 12)
    const panned = await bounds(shape)
    const bar = await bounds(toolbar)
    expect(bar.x).toBeGreaterThanOrEqual(stage.x)
    const gap = bar.y - (panned.y + panned.height)
    expect(gap).toBeGreaterThan(4)
    expect(gap).toBeLessThanOrEqual(10)

    await page.keyboard.press('Shift+Digit2')
    await centeredAbove()

    await chooseTool(page, 'Sticky note')
    await page.mouse.click(800, 390)
    const editor = page.getByRole('textbox', { name: 'Edit sticky note' })
    await expect(editor).toBeFocused()
    await editor.fill('Style me')
    await tool('Select').click()
    await expect(editor).toBeHidden()
    await toolbar.getByRole('button', { name: 'Style' }).click()
    await expect(inspector.getByLabel('Sticky note color', { exact: true })).toBeVisible()
    const note = await bounds(page.locator('[data-kind="note"]'))
    const font = inspector.getByRole('combobox', { name: 'Font size' })
    await font.selectOption('24')
    await expect(inspector.getByText('24', { exact: true })).toBeVisible()
    await inspector.getByRole('button', { name: 'Close inspector' }).click()
    const noteToolbar = await bounds(toolbar)
    expect(noteToolbar.width).toBeLessThanOrEqual(172)
    expect(note.y - (noteToolbar.y + noteToolbar.height)).toBeCloseTo(10, 0)
  })
})

test('keeps selection controls within the phone viewport and clear of the board tools', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const shape = { id: 'left', kind: 'rect', x: 0, y: 0, w: 65, h: 50 }
    const saved = await request.post(origin + '/api/boards/' + board.id, { data: {
      version: board.version, put: [shape, { ...shape, id: 'right', x: 100 }],
    } })
    expect(saved.ok()).toBe(true)
    await page.setViewportSize({ width: 320, height: 740 })
    await page.goto(origin + '/boards/' + board.id)
    await page.locator('[data-object="left"]').click()
    await page.keyboard.press('Control+a')

    const toolbar = page.getByRole('group', { name: 'Selection tools' })
    const dock = page.getByRole('navigation', { name: 'Canvas tools' })
    const view = page.getByRole('group', { name: 'View controls' })
    await chooseTool(page, 'Pan')
    await drag(page, 170, 480, 144, 239)

    const bar = await bounds(toolbar)
    const viewControls = await bounds(view)
    const dockBounds = await bounds(dock)
    expect(bar.x).toBeGreaterThanOrEqual(0)
    expect(bar.x + bar.width).toBeLessThanOrEqual(320)
    expect(bar.y + bar.height).toBeLessThan(viewControls.y)
    expect(bar.y + bar.height).toBeLessThan(dockBounds.y)
    await toolbar.getByRole('button', { name: 'Arrange' }).click()
    const inspector = page.getByRole('region', { name: 'Selection inspector' })
    const align = inspector.getByRole('button', { name: 'Align bottom' })
    expect((await bounds(inspector)).height).toBeLessThanOrEqual(740 * .6)
    await align.scrollIntoViewIfNeeded()
    await expect(align).toBeInViewport()
    await expect(align).toBeEnabled()
    await align.click()
  })
})

test('keeps a freehand stroke compact while previewing the selected thickness', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.goto(origin + '/boards/' + board.id)
    const saved = page.waitForResponse(response =>
      response.request().method() === 'POST' && response.url().endsWith('/boards/' + board.id))
    await page.getByRole('button', { name: 'Freehand' }).click()
    await drag(page, 340, 260, 180, 35)
    const bar = page.getByRole('group', { name: 'Selection tools' })
    await bar.getByRole('button', { name: 'Style' }).click()
    const inspector = page.getByRole('region', { name: 'Selection inspector' })
    const width = inspector.getByRole('combobox', { name: 'Stroke width' })
    await width.selectOption('5')
    await expect(inspector.locator('svg[viewBox="0 0 18 10"] path')).toHaveAttribute('stroke-width', '5')
    const box = await bounds(bar)
    expect(box.height).toBeLessThanOrEqual(46)
    expect(box.width).toBeLessThanOrEqual(172)
    const creation = await saved
    expect((await creation.json()).objects[0].points).toEqual(creation.request().postDataJSON().put[0].points)
    await expect.poll(async () => (await (await request.get(origin + '/api/boards/' + board.id)).json()).objects[0].stroke).toBe(5)
  })
})

for (const [width, height] of [[390, 844], [1120, 760]] as const) {
  test(`focuses creation and selection inspectors and returns focus at ${width}×${height}`, async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      await page.setViewportSize({ width, height })
      await page.goto(origin + '/boards/' + board.id)
      const dock = page.getByRole('navigation', { name: 'Canvas tools' })
      await chooseTool(page, 'Rectangle')
      const shapes = dock.getByRole('button', { name: 'Shapes tools' })
      await shapes.press('Enter')
      const family = page.getByRole('dialog', { name: 'Shapes tools' })
      await family.getByRole('button', { name: 'Next drawing style' }).press('Enter')
      const creation = page.getByRole('region', { name: 'Next drawing style' })
      const creationClose = creation.getByRole('button', { name: 'Close inspector' })
      await expect(creationClose).toBeFocused()
      if (width < 600) await expect(dock).toBeHidden()
      else await expect(dock).toBeVisible()
      // The next Tab enters the inspector's fields. Its focus survives a property update.
      await page.keyboard.press('Tab')
      await expect.poll(() => creation.evaluate(element => element.contains(document.activeElement))).toBe(true)
      const stroke = creation.getByRole('combobox', { name: 'Stroke width' })
      await stroke.focus()
      await stroke.selectOption('5')
      await expect(stroke).toBeFocused()
      await creationClose.press('Escape')
      await expect(creation).toBeHidden()
      await expect(shapes).toBeFocused()
      await expect(dock).toBeVisible()
      await drag(page, 100, 220, 140, 100)
      await page.getByRole('button', { name: 'Select', exact: true }).click()
      const toolbar = page.getByRole('group', { name: 'Selection tools' })
      const style = toolbar.getByRole('button', { name: 'Style', exact: true })
      const arrange = toolbar.getByRole('button', { name: 'Arrange', exact: true })
      const inspector = page.getByRole('region', { name: 'Selection inspector' })
      const close = inspector.getByRole('button', { name: 'Close inspector' })
      for (const opener of [style, arrange]) {
        await opener.press('Enter')
        await expect(close).toBeFocused()
        await page.keyboard.press('Tab')
        await expect.poll(() => inspector.evaluate(element => element.contains(document.activeElement))).toBe(true)
        await close.press('Escape')
        await expect(inspector).toBeHidden()
        await expect(opener).toBeFocused()
      }
      await style.press('Enter')
      const arrangeTab = inspector.getByRole('button', { name: 'Arrange', exact: true })
      await arrangeTab.press('Enter')
      await expect(arrangeTab).toBeFocused()
      await close.click()
      await expect(style).toBeFocused()
    })
  })
}

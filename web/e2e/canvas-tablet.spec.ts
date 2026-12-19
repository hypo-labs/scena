import { expect, test } from '@playwright/test'
import { chooseTool, withBoard } from './canvas-fixture'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 744, height: 995 } })

test('keeps the chosen side and reveals tools across rotation and split view', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.goto(origin + '/boards/' + board.id)
    const position = page.getByLabel('Toolbar position')
    const dock = page.getByRole('navigation', { name: 'Canvas tools' })
    await position.selectOption('left')
    await expect(dock).toHaveAttribute('data-position', 'left')
    expect((await dock.boundingBox())!.x).toBeLessThan(40)
    await position.selectOption('right')
    await page.reload()
    await expect(position).toHaveValue('right')
    for (const [width, height] of [[1133, 680], [834, 1100], [1194, 740]] as const) {
      await page.setViewportSize({ width, height })
      await expect(dock).toBeInViewport({ ratio: 1 })
      const box = (await dock.boundingBox())!
      expect(box.x).toBeGreaterThan(width - 100)
      expect(box.y + box.height).toBeLessThan((await page.locator('.canvas-zoom').boundingBox())!.y)
      await page.keyboard.press('m')
      await expect(dock.getByRole('button', { name: 'Comment', exact: true })).toBeInViewport({ ratio: 1 })
    }
    await expect(dock.getByRole('button', { name: 'Select', exact: true })).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ width: 600, height: 480 })
    await chooseTool(page, 'Freehand')
    const view = page.getByRole('group', { name: 'View controls' })
    for (const side of ['left', 'right', 'bottom']) {
      await position.selectOption(side)
      await expect(view).toBeInViewport({ ratio: 1 })
      await expect(dock).toBeInViewport({ ratio: 1 })
      const a = (await view.boundingBox())!
      const b = (await dock.boundingBox())!
      expect(a.x >= b.x + b.width || b.x >= a.x + a.width || a.y >= b.y + b.height || b.y >= a.y + a.height).toBe(true)
    }
    await position.selectOption('right')
    await page.setViewportSize({ width: 390, height: 800 })
    await expect(dock).toHaveAttribute('data-position', 'bottom')
    await expect(position).toHaveCount(0)
    await page.setViewportSize({ width: 744, height: 995 })
    await expect(position).toHaveValue('right')
  })
})

test('tap a shape tool twice to keep placing shapes, unlock to select after placement', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.goto(origin + '/boards/' + board.id)
    const rectangle = page.getByRole('button', { name: 'Shapes tools', exact: true })
    const lock = page.getByRole('button', { name: 'Keep tool selected' })
    await chooseTool(page, 'Rectangle')
    await chooseTool(page, 'Rectangle')
    await expect(lock).toHaveAttribute('aria-pressed', 'true')
    for (const y of [220, 440]) {
      await page.touchscreen.tap(300, y)
      await expect(rectangle.locator('svg.lucide-square')).toBeVisible()
      await expect(page.locator('.canvas-stage')).toHaveAttribute('data-tool', 'rect')
    }
    await lock.tap()
    await page.touchscreen.tap(300, 660)
    await expect(page.locator('.canvas-stage')).toHaveAttribute('data-tool', 'select')
    await expect.poll(async () => {
      const saved = await request.get(origin + '/api/boards/' + board.id)
      return (await saved.json()).objects.length
    }).toBe(3)
  })
})

test('choosing a tool on the side dock preserves the board camera', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 1133, height: 680 })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByLabel('Toolbar position').selectOption('left')
    const world = page.locator('.canvas-world')
    const transform = await world.evaluate(element => element.style.transform)
    const dock = page.getByRole('navigation', { name: 'Canvas tools' })
    await dock.getByRole('button', { name: 'Draw tools' }).tap()
    const eraser = page.getByRole('button', { name: 'Eraser', exact: true })
    await expect(eraser).toBeInViewport()
    await eraser.tap()
    await expect(page.locator('.canvas-stage')).toHaveAttribute('data-tool', 'eraser')
    expect(await world.evaluate(element => element.style.transform)).toBe(transform)
  })
})

test('keeps expanded touch controls clear of the bottom toolbar on wide screens', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 1536, height: 960 })
    await page.goto(origin + '/boards/' + board.id)
    await chooseTool(page, 'Rectangle')
    await expect(page.getByRole('button', { name: 'Keep tool selected' })).toBeVisible()
    const dock = (await page.locator('.canvas-dock').boundingBox())!
    const controls = (await page.locator('.canvas-zoom').boundingBox())!
    expect(controls.y + controls.height).toBeLessThan(dock.y)
  })
})

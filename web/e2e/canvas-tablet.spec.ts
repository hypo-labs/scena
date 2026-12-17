import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'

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
    await dock.getByRole('button', { name: 'Scroll canvas tools up' }).tap()
    await expect(dock.getByRole('button', { name: 'Select', exact: true })).toBeInViewport({ ratio: 1 })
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
    const rectangle = page.getByRole('button', { name: 'Rectangle', exact: true })
    const lock = page.getByRole('button', { name: 'Keep tool selected' })
    await rectangle.tap()
    await rectangle.tap()
    await expect(lock).toHaveAttribute('aria-pressed', 'true')
    for (const y of [220, 440]) {
      await page.touchscreen.tap(300, y)
      await expect(rectangle).toHaveAttribute('aria-pressed', 'true')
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

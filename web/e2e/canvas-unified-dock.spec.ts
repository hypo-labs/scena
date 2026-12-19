import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { chooseThreads, chooseTool, openMore, withBoard } from './canvas-fixture'

const sizes = [[320, 568], [360, 740], [361, 700], [390, 844], [599, 800], [600, 480],
  [600, 800], [744, 995], [767, 1024], [768, 1024], [769, 1024], [844, 390], [1024, 768],
  [1133, 680], [1280, 800], [1500, 900], [1501, 900], [1536, 960]] as const

async function checkDock(page: Page, width: number, height: number, target: number) {
  const dock = page.locator('.canvas-dock-bottom')
  await expect.poll(async () => dock.evaluate((element, { width, height, target }) => {
    const outer = element.getBoundingClientRect()
    const buttons = [...element.querySelectorAll('button')].map(button => button.getBoundingClientRect())
    const clipped = buttons.some(box => box.width < target - .1 || box.height < target - .1 ||
      box.left < outer.left || box.right > outer.right + .1 || box.top < outer.top || box.bottom > outer.bottom + .1)
    const crossing = buttons.some((box, i) => buttons.slice(i + 1).some(other =>
      box.left < other.right - .1 && box.right > other.left + .1 && box.top < other.bottom - .1 && box.bottom > other.top + .1))
    return Math.abs(outer.left + outer.width / 2 - width / 2) <= 1 && outer.left >= 8 && outer.right <= width - 8 &&
      outer.bottom <= height - 20 && !clipped && !crossing
  }, { width, height, target })).toBe(true)
  if (width === 320) expect((await dock.boundingBox())!.width).toBe(300)
}

for (const touch of [false, true]) {
  test.describe(touch ? 'touch dock' : 'pointer dock', () => {
    test.use({ hasTouch: touch, isMobile: touch, viewport: { width: 1024, height: 768 } })
    test('keeps every control within the centered surface through viewport and zoom changes', async ({ page, request }) => {
      await withBoard(request, async (origin, board) => {
        await page.goto(origin + '/boards/' + board.id)
        const dock = page.locator('.canvas-dock-bottom')
        const stage = page.getByRole('main', { name: 'Canvas workspace' })
        const zoom = dock.getByRole('button', { name: 'Zoom presets' })
        const undo = dock.getByRole('button', { name: 'Undo', exact: true })
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height })
          await checkDock(page, width, height, touch || width < 600 || height < 480 ? 44 : 36)
          const historyBefore = await undo.boundingBox(), zoomBefore = await zoom.boundingBox()
          await zoom.click()
          await page.getByRole('button', { name: 'Zoom to 3000%', exact: true }).click()
          await expect(zoom).toHaveText('3000%')
          await stage.focus()
          await page.keyboard.press('r')
          await checkDock(page, width, height, touch || width < 600 || height < 480 ? 44 : 36)
          expect(await undo.boundingBox()).toEqual(historyBefore)
          expect(await zoom.boundingBox()).toEqual(zoomBefore)
          await stage.focus()
          await page.keyboard.press('Control+0')
          await expect(zoom).toHaveText('100%')
        }
        await page.setViewportSize({ width: 320, height: 568 })
        await page.mouse.move(140, 150)
        await page.mouse.wheel(0, 100000)
        await expect(zoom).toHaveText('0.005%')
        await checkDock(page, 320, 568, 44)
      })
    })
  })
}

test('keeps More and active family commands reachable and restores focus from the compact sheet', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(origin + '/boards/' + board.id)
    const dock = page.getByRole('navigation', { name: 'Canvas tools' })
    const more = dock.getByRole('button', { name: 'More tools' })
    await chooseTool(page, 'Rectangle')
    const shapes = dock.getByRole('button', { name: 'Shapes tools' })
    await shapes.click()
    const family = page.getByRole('dialog', { name: 'Shapes tools' })
    await family.getByRole('button', { name: 'Keep tool selected' }).click()
    await expect(shapes.locator('.canvas-tool-lock')).toBeVisible()
    const menu = await openMore(page)
    for (const name of ['Threads', 'Command palette', 'Pan', 'Lasso selection', 'Next drawing style', 'Keep tool selected', 'Undo', 'Redo', 'Search canvas', 'Canvas objects', 'Minimap', 'Show grid', 'Snap to grid', 'Canvas preferences', 'View mode', 'Zen mode', 'Keyboard shortcuts', 'Select all', 'Lock all objects', 'Unlock all objects', 'Clear drawing']) {
      await expect(menu.getByRole('button', { name, exact: true })).toHaveCount(1)
    }
    await expect(menu.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(more).toBeFocused()
    await more.press('Home')
    await expect(dock.getByRole('button', { name: 'Zoom out', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(dock.getByRole('button', { name: 'Shapes tools', exact: true })).toBeFocused()
    await page.keyboard.press('End')
    await expect(more).toBeFocused()
    await chooseThreads(page)
    await expect(page.getByRole('complementary', { name: 'Canvas inbox' })).toBeVisible()
    await page.getByRole('button', { name: 'Close threads' }).click()
    await expect(more).toBeFocused()
  })
})

test('Fit and Zoom to selection use space above the dock and beside persistent panels', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const seeded = await request.post(origin + '/api/boards/' + board.id, { data: { version: board.version, put: [
      { id: 'upper', kind: 'rect', x: 0, y: 0, w: 500, h: 250 },
      { id: 'lower', kind: 'rect', x: 550, y: 900, w: 500, h: 250 },
    ] } })
    expect(seeded.ok()).toBe(true)
    await page.setViewportSize({ width: 844, height: 390 })
    await page.goto(origin + '/boards/' + board.id)
    const dock = page.locator('.canvas-dock-bottom')
    const upper = page.locator('[data-object="upper"][data-kind="rect"]')
    const lower = page.locator('[data-object="lower"][data-kind="rect"]')
    await expect.poll(async () => (await lower.boundingBox())!.y + (await lower.boundingBox())!.height).toBeLessThan((await dock.boundingBox())!.y)
    await page.getByRole('button', { name: 'Fit canvas', exact: true }).click()
    await expect(upper).toBeInViewport({ ratio: 1 })
    await expect(lower).toBeInViewport({ ratio: 1 })
    await page.setViewportSize({ width: 1024, height: 768 })
    await (await openMore(page)).getByRole('button', { name: 'Minimap', exact: true }).click()
    const minimap = page.getByRole('region', { name: 'Minimap' })
    await minimap.getByRole('button', { name: 'Fit canvas from minimap' }).click()
    const below = (await lower.boundingBox())!, controls = (await dock.boundingBox())!
    expect(below.y + below.height).toBeLessThan(controls.y)
    await lower.click()
    await page.getByRole('button', { name: 'Zoom presets' }).click()
    await page.getByRole('button', { name: 'Zoom to selection', exact: true }).click()
    await expect(lower).toBeInViewport({ ratio: 1 })
    const selected = (await lower.boundingBox())!
    expect(selected.y + selected.height).toBeLessThan(controls.y)
  })
})

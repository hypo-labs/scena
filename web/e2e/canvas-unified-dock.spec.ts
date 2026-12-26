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
    return (width !== 320 || outer.width === 300) &&
      Math.abs(outer.left + outer.width / 2 - width / 2) <= 1 && outer.left >= 8 && outer.right <= width - 8 &&
      outer.bottom <= height - 20 && !clipped && !crossing
  }, { width, height, target })).toBe(true)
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
          // The previous compact dock can still fit after the viewport grows.
          // Wait for ResizeObserver to apply the new layout before measuring it.
          const target = touch || width < 600 || height < 480 ? 44 : 36
          await expect(undo).toHaveCSS('height', target + 'px')
          await checkDock(page, width, height, target)
          const historyBefore = await undo.boundingBox(), zoomBefore = await zoom.boundingBox()
          await zoom.click()
          await page.getByRole('button', { name: 'Zoom to 3000%', exact: true }).click()
          await expect(zoom).toHaveText('3000%')
          await stage.focus()
          await page.keyboard.press('r')
          await checkDock(page, width, height, target)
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
    await expect(family.getByRole('button', { name: 'Next drawing style' })).toBeVisible()
    await page.keyboard.press('Escape')
    const menu = await openMore(page)
    for (const name of ['Threads', 'Command palette', 'Pan', 'Lasso selection', 'Next drawing style', 'Undo', 'Redo', 'Search canvas', 'Canvas objects', 'Minimap', 'Show grid', 'Snap to grid', 'Canvas preferences', 'View mode', 'Zen mode', 'Keyboard shortcuts', 'Select all', 'Lock all objects', 'Unlock all objects', 'Clear drawing']) {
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
    const panel = (await minimap.boundingBox())!
    for (const object of [upper, lower]) {
      const box = (await object.boundingBox())!
      expect(box.x + box.width <= panel.x || box.x >= panel.x + panel.width || box.y + box.height <= panel.y || box.y >= panel.y + panel.height).toBe(true)
    }
    await lower.click()
    await page.getByRole('button', { name: 'Zoom presets' }).click()
    await page.getByRole('button', { name: 'Zoom to selection', exact: true }).click()
    await expect(lower).toBeInViewport({ ratio: 1 })
    const selected = (await lower.boundingBox())!
    expect(selected.y + selected.height).toBeLessThan(controls.y)
  })
})

test('retains all six compact tool targets at the minimum usable width and honors the bottom safe inset', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 295, height: 568 })
    await page.goto(origin + '/boards/' + board.id)
    const tools = page.getByRole('group', { name: 'Drawing tools' })
    const bottom = page.locator('.canvas-dock-bottom')
    for (const width of [295, 282, 283, 300, 319, 320]) {
      await page.setViewportSize({ width, height: 568 })
      await checkDock(page, width, 568, 44)
      await expect(tools.getByRole('button')).toHaveCount(6)
    }
    await page.setViewportSize({ width: 281, height: 568 })
    await checkDock(page, 281, 568, 44)
    await expect(tools.getByRole('button')).toHaveCount(5)
    await page.setViewportSize({ width: 600, height: 503 })
    await page.locator('.canvas-app').evaluate(element => (element as HTMLElement).style.setProperty('--canvas-safe-bottom', '24px'))
    await expect(bottom).toHaveAttribute('data-compact', 'true')
    await expect.poll(async () => {
      const box = (await bottom.boundingBox())!
      return 503 - box.y - box.height
    }).toBeCloseTo(24, 0)
    await page.setViewportSize({ width: 600, height: 504 })
    await expect(bottom).not.toHaveAttribute('data-compact', 'true')
  })
})

test('removes a covered dock from compact view panel focus and restores its opener', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(origin + '/boards/' + board.id)
    const dock = page.getByRole('navigation', { name: 'Canvas tools' })
    const more = page.getByRole('button', { name: 'More tools' })
    for (const name of ['Canvas preferences', 'Search canvas', 'Canvas objects']) {
      await (await openMore(page)).getByRole('button', { name, exact: true }).click()
      const panel = page.getByRole('region', { name, exact: true })
      await expect(panel).toBeVisible()
      await expect(dock).toBeHidden()
      await expect.poll(() => panel.evaluate(element => element.contains(document.activeElement))).toBe(true)
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement?.closest('.canvas-dock') === null)).toBe(true)
      await panel.getByRole('button', { name: 'Close ' + name.toLowerCase() }).click()
      await expect(more).toBeFocused()
      await expect(dock).toBeVisible()
    }
  })
})

test('navigates the family grid into single-column active tool actions and respects RTL positions', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(origin + '/boards/' + board.id)
    await chooseTool(page, 'Rectangle')
    const shapes = page.getByRole('button', { name: 'Shapes tools' })
    await shapes.click()
    const family = page.getByRole('dialog', { name: 'Shapes tools' })
    await family.getByRole('button', { name: 'Rectangle', exact: true }).focus()
    await page.keyboard.press('ArrowDown')
    await expect(family.getByRole('button', { name: 'Diamond', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(family.getByRole('button', { name: 'Next drawing style' })).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(family.getByRole('button', { name: 'Diamond', exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await (await openMore(page)).getByRole('button', { name: 'Canvas preferences' }).click()
    await page.getByLabel('Language').selectOption('ar')
    await page.keyboard.press('Escape')
    await page.locator('[data-chooser="Shapes tools"]').click()
    const rectangle = page.getByRole('button', { name: 'مستطيل', exact: true })
    const ellipse = page.getByRole('button', { name: 'قطع ناقص', exact: true })
    expect((await rectangle.boundingBox())!.x).toBeGreaterThan((await ellipse.boundingBox())!.x)
    await rectangle.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(ellipse).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(rectangle).toBeFocused()
  })
})

test.describe('touch panel clearance', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 600, height: 480 } })

  test('keeps a populated pinned library within the workspace and transient menus above it', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      await page.goto(origin + '/boards/' + board.id)
      await page.getByRole('button', { name: 'Insert', exact: true }).tap()
      await page.getByRole('button', { name: 'Drawing library', exact: true }).tap()
      const library = page.getByRole('dialog', { name: 'Drawing library' })
      const payload = { type: 'excalidrawlib', version: 1, library: Array.from({ length: 8 }, (_, i) => [
        { id: 'box-' + i, type: 'rectangle', x: 0, y: 0, width: 100, height: 80 },
      ]) }
      await library.locator('input[type=file]').setInputFiles({ name: 'library.excalidrawlib', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)) })
      await expect(library.getByText('8 items ready to add')).toBeVisible()
      await library.getByRole('button', { name: 'Add library items' }).click()
      await library.getByLabel('Keep library open').check()
      await expect(library.getByRole('button', { name: 'Close', exact: true })).toBeInViewport({ ratio: 1 })
      const bounds = (await library.boundingBox())!
      const dock = (await page.locator('.canvas-dock-bottom').boundingBox())!
      const header = (await page.locator('.canvas-header').boundingBox())!
      expect(bounds.y).toBeGreaterThanOrEqual(header.y + header.height)
      expect(bounds.y + bounds.height).toBeLessThan(dock.y)
      const menu = await openMore(page)
      await menu.getByRole('button', { name: 'Minimap', exact: true }).click()
      await expect(page.getByRole('region', { name: 'Minimap' })).toBeVisible()
      await library.getByRole('button', { name: 'Close', exact: true }).tap()
      await expect(library).toBeHidden()
    })
  })

  test('keeps sync notices and minimap clear of the left rail and discussions and picker clear of the right rail', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      await page.setViewportSize({ width: 900, height: 501 })
      await page.goto(origin + '/boards/' + board.id)
      await (await openMore(page)).getByLabel('Toolbar position').selectOption('left')
      await page.keyboard.press('Escape')
      const rail = page.locator('.canvas-dock-rail')
      await expect(rail).toHaveAttribute('data-position', 'left')
      const api = origin + '/api/boards/' + board.id
      await page.route(api, route => route.abort())
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      const status = page.locator('.canvas-status').filter({ hasText: 'Reconnecting' })
      await expect(status).toBeVisible()
      let railBox = (await rail.boundingBox())!
      expect((await status.boundingBox())!.x).toBeGreaterThanOrEqual(railBox.x + railBox.width + 9)
      await page.unroute(api)
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect(status).toBeHidden()
      await (await openMore(page)).getByRole('button', { name: 'Minimap' }).click()
      const minimap = page.getByRole('region', { name: 'Minimap' })
      expect((await minimap.boundingBox())!.x).toBeGreaterThanOrEqual(railBox.x + railBox.width + 9)
      await minimap.getByRole('button', { name: 'Close minimap' }).click()
      await (await openMore(page)).getByLabel('Toolbar position').selectOption('right')
      await page.keyboard.press('Escape')
      await expect(rail).toHaveAttribute('data-position', 'right')
      railBox = (await rail.boundingBox())!
      await chooseThreads(page)
      const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
      const inboxBox = (await inbox.boundingBox())!
      expect(inboxBox.x + inboxBox.width).toBeLessThanOrEqual(railBox.x - 9)
      await page.getByRole('button', { name: 'Add artifact', exact: true }).click()
      const picker = page.getByRole('region', { name: 'Add an artifact' })
      const pickerBox = (await picker.boundingBox())!
      expect(pickerBox.x + pickerBox.width).toBeLessThanOrEqual(railBox.x - 9)
    })
  })
})

test('fits a new slide and a newly imported canvas above the compact dock', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 844, height: 390 })
    await page.goto(origin + '/boards/' + board.id)
    const dock = page.locator('.canvas-dock-bottom')
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Add slide', exact: true }).click()
    const slide = page.locator('[data-kind="frame"]')
    await expect.poll(async () => {
      const frame = (await slide.boundingBox())!
      return frame.y + frame.height
    }).toBeLessThan((await dock.boundingBox())!.y - 9)
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Import drawing', exact: true }).click()
    const importer = page.getByRole('dialog', { name: 'Import drawing' })
    const drawing = { type: 'excalidraw', version: 2, elements: [{ id: 'large', type: 'rectangle', x: 4000, y: 5000, width: 960, height: 540 }] }
    await importer.getByLabel('Drawing JSON').fill(JSON.stringify(drawing))
    await importer.getByLabel('Open in').selectOption('new')
    await importer.getByRole('button', { name: 'Open new canvas' }).click()
    await expect(page).not.toHaveURL(origin + '/boards/' + board.id)
    const imported = page.locator('[data-kind="rect"]')
    await expect(imported).toBeInViewport({ ratio: 1 })
    await expect.poll(async () => {
      const box = (await imported.boundingBox())!
      return box.y + box.height
    }).toBeLessThan((await dock.boundingBox())!.y - 9)
    const camera = await page.locator('.canvas-world').evaluate(element => element.style.transform)
    await page.reload()
    await expect.poll(() => page.locator('.canvas-world').evaluate(element => element.style.transform)).toBe(camera)
  })
})

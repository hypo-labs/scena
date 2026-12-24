import { expect, test } from '@playwright/test'
import type { CanvasObject } from '../src/canvas/model'
import { chooseTool, withBoard } from './canvas-fixture'

test.describe('canvas controls on a phone', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('keeps fitted card actions full size and anchored to the clipped preview', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const published = await request.post(origin + '/api/publish', { data: {
        title: 'Prototype', html: `<!doctype html><button data-scena-anchor onclick="this.textContent = 'Updated'">Run</button>`,
      } })
      expect(published.ok()).toBe(true)
      const { review_id: review } = await published.json() as { review_id: string }
      const first: CanvasObject = { id: 'first', kind: 'artifact', review, x: 0, y: 0, w: 650, h: 480 }
      const frame: CanvasObject = { id: 'frame', kind: 'frame', text: 'Review frame', x: 780, y: 0, w: 310, h: 450 }
      const second: CanvasObject = { ...first, id: 'second', frame: frame.id, x: 24, y: -20, w: 380 }
      const tinyFrame: CanvasObject = { ...frame, id: 'tiny-frame', x: 780, y: 510, w: 90, h: 300 }
      const tiny: CanvasObject = { ...second, id: 'tiny', frame: tinyFrame.id, x: 0, y: 0 }
      const seed = await request.post(origin + '/api/boards/' + board.id, {
        data: { version: board.version, put: [first, frame, second, tinyFrame, tiny] },
      })
      expect(seed.ok()).toBe(true)
      await page.goto(origin + '/boards/' + board.id)

      // Fit the visible clipped previews, including their containing frames.
      await expect(page.getByRole('group', { name: 'View controls' })).toContainText('24%')
      const left = page.locator('article[data-object="first"]')
      const right = page.locator('article[data-object="second"]')
      const leftActions = left.getByRole('button', { name: 'Artifact actions for Prototype' })
      const rightActions = right.getByRole('button', { name: 'Artifact actions for Prototype' })
      const target = await rightActions.boundingBox()
      const label = await right.locator('.canvas-artifact-label').boundingBox()
      const clip = await right.locator('.canvas-artifact-clip').boundingBox()
      const leftLabel = await left.locator('.canvas-artifact-label').boundingBox()
      expect(target!.width).toBeGreaterThanOrEqual(43.9)
      expect(target!.height).toBeGreaterThanOrEqual(43.9)
      expect(label!.x).toBeCloseTo(clip!.x, 1)
      expect(label!.width).toBeCloseTo(clip!.width, 1)
      expect(label!.y).toBeCloseTo(clip!.y, 1)
      expect(leftLabel!.x + leftLabel!.width).toBeLessThan(label!.x)
      expect(await right.locator('iframe').evaluate(frame => frame.clientWidth)).toBe(second.w)

      await rightActions.press('Enter')
      const menu = page.getByRole('menu').and(page.locator('[data-open]'))
      await expect(menu.getByRole('menuitem', { name: 'Open artifact review' })).toHaveAttribute('href', '/reviews/' + review)
      await page.keyboard.press('Escape')
      await expect(menu).toBeHidden()
      await expect(rightActions).toBeFocused()
      await rightActions.tap()
      await menu.getByRole('menuitem', { name: 'Interact with preview' }).tap()
      const activeMenu = page.locator('.canvas-header').getByRole('button', { name: 'Artifact actions for Prototype' })
      await expect(activeMenu).toBeVisible()
      await expect(right.locator('.canvas-artifact-label')).toHaveCount(0)
      await right.frameLocator('iframe').getByRole('button', { name: 'Run' }).tap()
      await expect(right.frameLocator('iframe').getByRole('button', { name: 'Updated' })).toBeVisible()
      await activeMenu.tap()
      await menu.getByRole('menuitem', { name: 'Exit preview' }).tap()
      await rightActions.tap()
      await menu.getByRole('menuitem', { name: 'Focus artifact' }).tap()
      const exit = page.getByRole('button', { name: 'Exit focus' })
      await expect(exit).toBeFocused()
      await exit.tap()
      await expect(rightActions).toBeFocused()

      await leftActions.tap()
      await menu.getByRole('menuitem', { name: 'Comment on artifact' }).tap()
      await expect(left.getByRole('button', { name: 'Select element', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await leftActions.tap()
      await menu.getByRole('menuitem', { name: 'Exit preview' }).tap()
      await expect(left.locator('iframe')).toHaveAttribute('inert', '')

      const tinyCard = page.locator('article[data-object="tiny"]')
      const tinyActions = tinyCard.getByRole('button', { name: 'Artifact actions for Prototype' })
      await rightActions.focus()
      await page.keyboard.press('Tab')
      await expect(tinyActions).toBeFocused()
      await expect(tinyActions).toHaveCSS('opacity', '1')
      expect((await tinyActions.boundingBox())!.y).toBeGreaterThan(clip!.y + clip!.height)
      await page.keyboard.press('Enter')
      await expect(menu.getByRole('menuitem', { name: 'Interact with preview' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(tinyActions).toBeFocused()
      await tinyCard.locator('.canvas-artifact-clip').tap()
      await expect(tinyCard).toHaveAttribute('data-selected', 'true')
      await tinyActions.tap()
      await expect(menu.getByRole('menuitem', { name: 'Interact with preview' })).toBeVisible()
    })
  })

  test('fits every phone tool and retains the last family tool across keyboard and touch', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      await page.setViewportSize({ width: 320, height: 740 })
      await page.goto(origin + '/boards/' + board.id)
      const dock = page.getByRole('navigation', { name: 'Canvas tools' })
      const comment = dock.getByRole('button', { name: 'Comment', exact: true })
      const workspace = page.getByRole('main', { name: 'Canvas workspace' })
      await expect(dock.getByRole('group', { name: 'Drawing tools' }).getByRole('button')).toHaveCount(6)
      // The dock measures its rows before settling on the compact layout.
      await expect.poll(async () => (await dock.boundingBox())?.width).toBe(300)
      expect(await dock.getByRole('button').evaluateAll(buttons => buttons.every(button => {
        const box = button.getBoundingClientRect()
        return box.width >= 44 && box.height >= 44 && box.x >= 0 && box.right <= 320
      }))).toBe(true)
      const insert = dock.getByRole('button', { name: 'Insert', exact: true })
      await insert.tap()
      const sheet = page.getByRole('dialog', { name: 'Insert', exact: true })
      await expect(sheet).toBeVisible()
      const collapsed = (await sheet.boundingBox())!
      expect(collapsed.width).toBe(320)
      expect(collapsed.height).toBeLessThanOrEqual(740 * .6)
      expect(collapsed.y + collapsed.height).toBeCloseTo(740, 0)
      await sheet.getByRole('button', { name: 'Expand tools' }).tap()
      expect((await sheet.boundingBox())!.height).toBeGreaterThan(collapsed.height)
      await page.keyboard.press('Escape')
      await expect(sheet).toBeHidden()
      await expect(insert).toBeFocused()
      const options = page.getByRole('button', { name: 'Canvas options' })
      await options.tap()
      await expect(page.getByRole('menuitem', { name: 'Comment area' })).toBeVisible()
      await expect(page.getByRole('menuitemradio', { name: 'Dark' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(options).toBeFocused()
      await workspace.focus()
      await page.keyboard.press('p')
      await expect(page.getByRole('group', { name: 'View controls' })).toBeInViewport({ ratio: 1 })
      await dock.getByRole('button', { name: 'More tools' }).tap()
      await expect(page.getByRole('dialog', { name: 'More tools' }).getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await workspace.focus()
      await page.keyboard.press('m')
      await expect(comment).toHaveAttribute('aria-pressed', 'true')
      await expect(workspace).toBeFocused()
      await dock.getByRole('button', { name: 'Shapes tools' }).tap()
      await page.getByRole('button', { name: 'Diamond', exact: true }).tap()
      await expect(workspace).toHaveAttribute('data-tool', 'diamond')
      await dock.getByRole('button', { name: 'Shapes tools' }).tap()
      await expect(page.getByRole('button', { name: 'Diamond', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')

      await page.setViewportSize({ width: 1280, height: 844 })
      await expect(dock.getByRole('group', { name: 'Drawing tools' }).getByRole('button')).toHaveCount(8)
      await expect(dock.getByRole('button', { name: 'Shapes tools' }).locator('svg.lucide-diamond')).toBeVisible()
      await expect(dock).toBeInViewport({ ratio: 1 })
    })
  })
})

test('keeps keyboard focus when interacting releases a clipped card from its frame', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const published = await request.post(origin + '/api/publish', { data: {
      title: 'Clipped', html: '<!doctype html><button>Example</button>',
    } })
    const { review_id: review } = await published.json()
    const frame: CanvasObject = { id: 'frame', kind: 'frame', text: 'Frame', x: 0, y: 0, w: 170, h: 400 }
    const card: CanvasObject = { id: 'card', kind: 'artifact', review, frame: frame.id, x: 5, y: 60, w: 750, h: 300 }
    const seed = await request.post(origin + '/api/boards/' + board.id, {
      data: { version: board.version, put: [frame, card] },
    })
    expect(seed.ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const trigger = page.getByRole('button', { name: 'Artifact actions for Clipped' })
    await trigger.press('Enter')
    const enter = page.getByRole('menuitem', { name: 'Interact with preview' })
    await expect(enter).toBeEnabled()
    await enter.press('Enter')
    const exit = page.getByRole('button', { name: 'Exit preview' })
    await expect(exit).toBeFocused()
    await exit.press('Enter')
    await expect(trigger).toBeFocused()
  })
})

test('keeps focus on active artifact controls across zoom without taking it from the workspace', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const published = await request.post(origin + '/api/publish', { data: {
      title: 'Tall', html: '<!doctype html><button>Example</button>',
    } })
    const { review_id: review } = await published.json()
    const card: CanvasObject = { id: 'card', kind: 'artifact', review, x: 0, y: 0, w: 750, h: 580 }
    const seed = await request.post(origin + '/api/boards/' + board.id, {
      data: { version: board.version, put: [card] },
    })
    expect(seed.ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const interact = page.getByRole('button', { name: 'Interact with preview' })
    await expect(interact).toBeEnabled()
    await interact.press('Enter')
    const exit = page.getByRole('button', { name: 'Exit preview' })
    await expect(exit).toBeFocused()
    // The fitted camera reserves the dock, so zoom until neither edge has room for actions.
    const menu = page.locator('.canvas-header').getByRole('button', { name: 'Artifact actions for Tall' })
    let zoomSteps = 0
    do {
      await page.keyboard.press('=')
      zoomSteps++
    } while (!(await menu.isVisible()) && zoomSteps < 4)
    await expect(menu).toBeFocused()
    for (let i = 0; i < zoomSteps; i++) await page.keyboard.press('-')
    await expect(exit).toBeFocused()
    const workspace = page.getByRole('main', { name: 'Canvas workspace' })
    await workspace.focus()
    for (let i = 0; i < zoomSteps; i++) await page.keyboard.press('=')
    await expect(menu).toBeVisible()
    await expect(workspace).toBeFocused()
  })
})

test('shares shortcuts, remembered tools, selection actions and role gates with command search', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    await page.goto(origin + '/boards/' + board.id)
    const dock = page.getByRole('navigation', { name: 'Canvas tools' })
    const workspace = page.getByRole('main', { name: 'Canvas workspace' })
    await dock.getByRole('button', { name: 'Shapes tools' }).click()
    await page.getByRole('button', { name: 'Diamond', exact: true }).click()
    await expect(dock.getByRole('button', { name: 'Diamond', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await workspace.focus()
    await page.keyboard.press('v')
    await dock.getByRole('button', { name: 'Diamond', exact: true }).click()
    await expect(workspace).toHaveAttribute('data-tool', 'diamond')
    await page.mouse.move(260, 200)
    await page.mouse.down()
    await page.mouse.move(380, 300)
    await page.mouse.up()
    await expect(page.locator('[data-kind="diamond"]')).toBeVisible()
    await workspace.focus()
    await page.keyboard.press('Control+/')
    const palette = page.getByRole('dialog', { name: 'Command palette' })
    await palette.getByRole('searchbox').fill('duplicate')
    await palette.getByRole('searchbox').press('Enter')
    await expect.poll(async () => (await (await request.get(api)).json()).objects.length).toBe(2)
    await expect(palette).toBeHidden()
    await page.locator('[data-kind="diamond"]').last().click({ button: 'right' })
    const context = page.getByRole('dialog', { name: 'Canvas actions' })
    await context.getByRole('button', { name: 'Delete selection' }).click()
    await expect.poll(async () => (await (await request.get(api)).json()).objects.length).toBe(1)

    const snapshot = await (await request.get(api)).json()
    await page.route(api, route => route.request().method() === 'GET'
      ? route.fulfill({ json: { ...snapshot, role: 'viewer' } }) : route.continue())
    await page.reload()
    await expect(dock.getByRole('button', { name: 'Shapes tools' })).toBeDisabled()
    await workspace.focus()
    await page.keyboard.press('d')
    await expect(workspace).toHaveAttribute('data-tool', 'select')
    await page.keyboard.press('Control+/')
    await palette.getByRole('searchbox').fill('diamond')
    await expect(palette.getByText('No matching commands')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(workspace).toBeFocused()
  })
})

test('keeps the selected tool active after each use until another tool is chosen', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    await page.goto(origin + '/boards/' + board.id)
    const workspace = page.getByRole('main', { name: 'Canvas workspace' })
    const count = async () => (await (await request.get(api)).json()).objects.length
    await chooseTool(page, 'Freehand')
    for (const [x, y] of [[220, 220], [320, 260]] as const) {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 90, y + 50)
      await page.mouse.up()
      await expect(workspace).toHaveAttribute('data-tool', 'draw')
    }
    await expect.poll(count).toBe(2)
    await chooseTool(page, 'Rectangle')
    await page.mouse.move(220, 420)
    await page.mouse.down()
    await page.mouse.move(340, 500)
    await page.mouse.up()
    await expect(workspace).toHaveAttribute('data-tool', 'rect')
    await expect.poll(count).toBe(3)
    await chooseTool(page, 'Text')
    await page.mouse.click(520, 420)
    await expect(workspace).toHaveAttribute('data-tool', 'text')
    const editor = page.getByRole('textbox', { name: 'Edit text' })
    await editor.fill('First text')
    await page.mouse.click(720, 480)
    await expect(editor).toBeHidden()
    await expect(workspace).toHaveAttribute('data-tool', 'text')
    await expect.poll(count).toBe(4)
    await page.keyboard.press('v')
    await expect(workspace).toHaveAttribute('data-tool', 'select')
  })
})

import { expect, test } from '@playwright/test'
import type { CanvasObject } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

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

      await expect(page.getByRole('group', { name: 'View controls' })).toContainText('22%')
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
      await expect(left.getByRole('button', { name: 'Pick element', exact: true })).toHaveAttribute('aria-pressed', 'true')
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

  test('shows dock overflow and reveals a shortcut tool without moving keyboard focus', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      await page.goto(origin + '/boards/' + board.id)
      const dock = page.getByRole('navigation', { name: 'Canvas tools' })
      const left = dock.getByRole('button', { name: 'Scroll canvas tools left' })
      const right = dock.getByRole('button', { name: 'Scroll canvas tools right' })
      const comment = dock.getByRole('button', { name: 'Comment', exact: true })
      const workspace = page.getByRole('main', { name: 'Canvas workspace' })
      await expect(left).toBeDisabled()
      await expect(right).toBeEnabled()
      await expect(comment).not.toBeInViewport()
      await right.tap()
      await expect(left).toBeEnabled()

      await workspace.focus()
      await page.keyboard.press('m')
      await expect(comment).toHaveAttribute('aria-pressed', 'true')
      await expect(comment).toBeInViewport({ ratio: 1 })
      await expect(workspace).toBeFocused()
      await expect.poll(() => page.locator('body').evaluate(body => body.scrollWidth)).toBe(390)

      await left.tap()
      await left.tap()
      await expect(comment).not.toBeInViewport()
      await page.keyboard.press('m')
      await expect(comment).toBeInViewport({ ratio: 1 })
      await dock.locator('.canvas-dock-track').evaluate(track => { track.scrollLeft = track.scrollWidth })
      await expect(dock.getByRole('button', { name: 'Delete selection' })).toBeInViewport({ ratio: 1 })
      await expect(right).toBeDisabled()

      await page.setViewportSize({ width: 1280, height: 844 })
      await expect(right).toHaveCount(0)
      await expect(dock.getByRole('button', { name: 'Select', exact: true })).toBeInViewport({ ratio: 1 })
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
    await page.keyboard.press('=')
    const menu = page.getByRole('button', { name: 'Artifact actions for Tall' })
    await expect(menu).toBeFocused()
    await page.keyboard.press('-')
    await expect(exit).toBeFocused()
    const workspace = page.getByRole('main', { name: 'Canvas workspace' })
    await workspace.focus()
    await page.keyboard.press('=')
    await expect(menu).toBeVisible()
    await expect(workspace).toBeFocused()
  })
})

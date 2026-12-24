import { expect, test, type Locator } from '@playwright/test'
import { chooseThreads, chooseTool, withBoard } from './canvas-fixture'

async function checkControl(button: Locator, target: number) {
  await expect(button).toHaveCSS('border-radius', '9px')
  const box = await button.boundingBox()
  expect(box?.width).toBeGreaterThanOrEqual(target)
  expect(box?.height).toBeGreaterThanOrEqual(target)
}

for (const touch of [false, true]) {
  test.describe(touch ? 'touch' : 'pointer', () => {
    test.use({ hasTouch: touch, viewport: { width: touch ? 390 : 1280, height: 844 } })

    test('keeps Home, canvas tools and the inspector on the same control scale', async ({ page, request }) => {
      await withBoard(request, async (origin, board) => {
        const target = touch ? 44 : 32
        await page.goto(origin)
        const gallery = page.getByRole('button', { name: 'Gallery view' })
        await checkControl(gallery, target)
        await expect(gallery.locator('svg')).toHaveCSS('width', touch ? '18px' : '16px')
        await expect(gallery.locator('svg')).toHaveCSS('stroke-width', '1.7px')
        await expect(page.getByRole('group', { name: 'Layout' })).toHaveCSS('border-radius', '13px')
        await expect(page.locator('.catalog-sheet').first()).toHaveCSS('border-radius', '13px')
        await gallery.focus()
        await expect(gallery).toHaveCSS('outline-width', '2px')

        await page.goto(origin + '/boards/' + board.id)
        const presence = await request.post(origin + '/api/boards/' + board.id + '/presence', { data: {
          session: 'guest', name: 'Maria Lee', camera: { x: 0, y: 0, zoom: 1 },
        } })
        expect(presence.ok()).toBe(true)
        const participant = page.getByRole('button', { name: 'Follow Maria Lee' })
        await checkControl(participant, target)
        await expect(participant.getByText('ML')).toHaveCSS('border-radius', '9px')
        const dock = page.locator('.canvas-dock-bottom')
        await expect(dock).toHaveCSS('border-radius', '13px')
        const undo = dock.getByRole('button', { name: 'Undo', exact: true })
        await checkControl(undo, target)
        await expect(undo.locator('svg')).toHaveCSS('width', touch ? '18px' : '16px')
        await expect(undo.locator('svg')).toHaveCSS('stroke-width', '1.7px')
        await chooseThreads(page)
        const panel = page.getByRole('complementary', { name: 'Canvas inbox' })
        await expect(panel).toHaveCSS('border-radius', touch ? '14px 14px 0px 0px' : '13px')
        await panel.getByRole('button', { name: 'Close threads' }).click()

        await chooseTool(page, 'Rectangle')
        await page.getByRole('main', { name: 'Canvas workspace' }).press('Control+/')
        const commands = page.getByRole('dialog', { name: 'Command palette' })
        await commands.getByRole('button', { name: 'Next drawing style' }).click()
        const inspector = page.getByRole('region', { name: 'Next drawing style' })
        await expect(inspector).toHaveCSS('border-radius', touch ? '14px 14px 0px 0px' : '13px')
        const color = inspector.getByRole('button', { name: 'Background #1971c2' })
        await checkControl(color, target)
        await color.click()
        await expect(color).toHaveAttribute('aria-pressed', 'true')
      })
    })
  })
}

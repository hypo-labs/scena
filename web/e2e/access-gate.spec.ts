import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'

test('sign-in shows one Scena signature at its original proportions in both themes', async ({ page, request }) => {
  await withBoard(request, async origin => {
    const response = await request.get(origin)
    const body = (await response.text()).replace('content="hosted"', 'content="authenticated"')
    await page.route(origin + '/', route => route.fulfill({ response, body }))
    await page.route('**/api/auth/session', route => route.fulfill({ json: {
      authenticated: false, providers: [{ id: 'example', label: 'Example', login_url: '/login/example' }],
    } }))
    await page.goto(origin)
    await expect(page.getByRole('heading', { name: 'Sign in to Scena' })).toBeFocused()
    const gate = page.getByRole('main')
    await expect(gate.locator('.access-ribbons')).toHaveCount(0)
    const logo = gate.getByRole('img', { name: 'Scena' })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(logo).toHaveAttribute('src', new RegExp('scena-lockup-' + colorScheme))
      await logo.evaluate((image: HTMLImageElement) => image.decode())
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 844 })
        const box = await logo.boundingBox()
        expect(box?.width).toBe(160)
        expect(box?.height).toBeCloseTo(160 * 90 / 548.285, 1)
        expect(box?.x).toBe((width - 160) / 2)
      }
    }
  })
})

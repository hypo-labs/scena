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
    await expect(gate.getByRole('heading')).toHaveCSS('font-weight', '500')
    await expect(gate.locator('.access-gate-description')).toHaveCSS('font-size', '16px')
    const primary = gate.getByRole('link', { name: 'Continue with Example' })
    await expect(primary).toHaveCSS('border-radius', '9px')
    await page.keyboard.press('Tab')
    await expect(primary).toBeFocused()
    await expect(primary).toHaveCSS('outline-width', '2px')
    await expect(gate.locator('.access-ribbons')).toHaveCount(0)
    const logo = gate.getByRole('img', { name: 'Scena' })
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await expect(primary).toHaveCSS('outline-color', colorScheme === 'light' ? 'rgb(255, 250, 244)' : 'rgb(50, 29, 19)')
      await expect(primary).toHaveCSS('background-color', colorScheme === 'light' ? 'rgb(89, 54, 40)' : 'rgb(241, 177, 141)')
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

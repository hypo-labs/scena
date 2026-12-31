import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { withHosted } from './hosted-fixture'

const orbit = fileURLToPath(new URL('../../deploy/theme/orbit.css', import.meta.url))

test('applies the packaged identity to hosted controls and leaves the artifact alone', async ({ page, request }) => {
  await withHosted(request, async origin => {
    await page.context().grantPermissions(['local-network-access'], { origin })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto(origin)
    await expect(page.getByRole('link', { name: 'Orbit · Home' })).toBeVisible()
    await expect(page).toHaveTitle(/Orbit$/)
    await expect(page.locator('link[rel="apple-touch-startup-image"]')).toHaveCount(0)
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', /^data:image\/png;base64,/)
    const manifest = await request.get(origin + '/assets/scena.webmanifest')
    expect(await manifest.json()).toMatchObject({ name: 'Orbit', icons: [{ src: expect.stringMatching(/^data:image\/png/) }] })

    const create = page.getByRole('button', { name: 'New canvas' })
    await expect(create).toHaveCSS('background-color', 'rgb(82, 51, 213)')
    await expect(create).toHaveCSS('border-radius', '24px')
    await expect(create).toHaveCSS('box-shadow', /rgb\(39, 22, 116\)/)
    await create.hover()
    await expect(create).toHaveCSS('background-color', 'rgb(64, 33, 191)')
    await page.getByRole('button', { name: /^Color theme/ }).click()
    const dark = page.getByRole('menuitemradio', { name: 'Dark' })
    await expect(dark).toHaveCSS('font-family', /system-ui/)
    await dark.click()
    await expect(create).toHaveCSS('background-color', 'rgb(206, 255, 100)')
    await page.getByRole('button', { name: 'Import HTML' }).click()
    const dialog = page.getByRole('dialog', { name: 'Import HTML' })
    await expect(dialog).toHaveCSS('padding', '24px')
    await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toHaveCSS('background-color', 'rgb(65, 59, 118)')
    await page.keyboard.press('Escape')

    const board = await request.post(origin + '/api/boards', { data: { title: 'Design exploration' } })
    await page.goto(origin + '/boards/' + (await board.json()).id)
    await expect(page.locator('.canvas-stage')).toHaveCSS('background-color', 'rgb(17, 16, 41)')
    await expect(page.locator('.canvas-dock-bottom')).toHaveCSS('border-radius', '20px')
    const html = '<!doctype html><title>Scena samples</title><p>Original</p>'
    const result = await request.post(origin + '/api/publish', { data: { title: 'Scena samples', html } })
    await page.goto(origin + '/reviews/' + (await result.json()).review_id)
    await expect(page).toHaveTitle('Scena samples · Orbit')
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await expect(page.locator('.review-toolbar')).toBeVisible()
    const document = page.frameLocator('.artifact-frame')
    await expect(document.getByText('Original')).toBeVisible()
    await expect(document.locator('html')).not.toHaveAttribute('data-branded')
    await expect(document.locator('link[href="/assets/instance.css"]')).toHaveCount(0)
  }, orbit)
})

import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { withHosted } from './hosted-fixture'

const orbit = fileURLToPath(new URL('../../deploy/theme/orbit/theme.json', import.meta.url))

test('applies the packaged identity to hosted controls and leaves the artifact alone', async ({ page, request }) => {
  await withHosted(request, async (origin, preview) => {
    await page.context().grantPermissions(['local-network-access'], { origin })
    await page.emulateMedia({ colorScheme: 'light' })
    await page.goto(origin)
    await expect(page.getByRole('link', { name: 'Orbit · Home' })).toBeVisible()
    await expect(page).toHaveTitle(/Orbit$/)
    await expect(page.locator('link[rel="apple-touch-startup-image"]')).toHaveCount(0)
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', /^\/assets\/brand-/)
    const manifest = await request.get(origin + '/assets/scena.webmanifest')
    expect(await manifest.json()).toMatchObject({ name: 'Orbit', icons: [{ src: expect.stringMatching(/^\/assets\/brand-/) }] })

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
    await page.mouse.move(0, 0)
    await expect(create).toHaveCSS('background-color', 'rgb(206, 255, 100)')
    await page.getByRole('button', { name: 'Import HTML' }).click()
    const dialog = page.getByRole('dialog', { name: 'Import HTML' })
    await expect(dialog).toHaveCSS('padding', '24px')
    await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toHaveCSS('background-color', 'rgb(65, 59, 118)')
    await page.keyboard.press('Escape')

    const board = await request.post(origin + '/api/boards', { data: { title: 'Design exploration' } })
    const { id } = await board.json()
    const api = origin + '/api/boards/' + id
    const { version } = await (await request.get(api)).json()
    expect((await request.post(api, { data: { version, put: [
      { id: 'old', kind: 'rect', x: 0, y: 0, w: 150, h: 90, text: 'Original label' },
    ] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + id)
    await expect(page.locator('g[data-object="old"] rect').last()).toHaveCSS('stroke', 'rgb(241, 177, 141)')
    await expect(page.locator('.canvas-shape-label')).toHaveCSS('color', 'rgb(245, 235, 226)')
    await expect(page.locator('.canvas-stage')).toHaveCSS('background-color', 'rgb(17, 16, 41)')
    await expect(page.locator('.canvas-dock-bottom')).toHaveCSS('border-radius', '20px')
    await page.goto(origin)
    await expect(page.locator('.canvas-map rect[stroke="var(--drawing-stroke)"]')).toHaveCSS('stroke', 'rgb(241, 177, 141)')
    await expect(page.locator('.canvas-map text')).toHaveCSS('fill', 'rgb(245, 235, 226)')
    const html = '<!doctype html><title>Scena samples</title><p>Original</p>'
    const result = await request.post(origin + '/api/publish', { data: { title: 'Scena samples', html } })
    await page.goto(origin + '/reviews/' + (await result.json()).review_id)
    await expect(page).toHaveTitle('Scena samples · Orbit')
    await page.getByRole('button', { name: 'Skip', exact: true }).click()
    await page.getByRole('button', { name: 'Expand review controls' }).click()
    await expect(page.locator('.review-toolbar')).toBeVisible()
    const document = page.frameLocator('.artifact-frame')
    await expect(document.getByText('Original')).toBeVisible()
    await expect(document.locator('html')).not.toHaveAttribute('data-branded')
    await expect(document.locator('link[href="/assets/instance.css"]')).toHaveCount(0)
    await page.goto(origin + '/slides/00000000-0000-4000-8000-000000000000')
    await expect(page).toHaveTitle('Presentation · Orbit')
    await expect(page.locator('[data-surface="slides"]')).toHaveCSS('background-color', 'rgb(25, 23, 56)')
    await page.goto(preview + '/preview/embed-provider?url=https://www.youtube-nocookie.com/embed/abc')
    await expect(page.getByRole('link')).toHaveCSS('border-radius', '24px')
  }, orbit)
})

test('standalone CSS still supports inline identity and automatic dark mode', async ({ page, request }, info) => {
  const css = info.outputPath('legacy.css')
  const png = (file: string) => 'data:image/png;base64,' + readFileSync(file).toString('base64')
  const light = png(join(dirname(orbit), 'icon.png'))
  const dark = png(fileURLToPath(new URL('../public/assets/scena-icon-180.png', import.meta.url)))
  writeFileSync(css, [
    '/* name: Legacy */', '/* icon: ' + light + ' */', '/* icon-dark: ' + dark + ' */',
    '/* logo: ' + light + ' */', '/* logo-dark: ' + dark + ' */', ':root { --button-radius: 23px }',
  ].join('\n'))
  await withHosted(request, async origin => {
    await page.goto(origin)
    const link = page.getByRole('link', { name: 'Legacy · Home' })
    await expect(link).toBeVisible()
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      const expected = colorScheme === 'light' ? light : dark
      await expect(link.locator('.catalog-logo')).toHaveAttribute('src', expected)
      await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', expected)
    }
    await expect(page.getByRole('button', { name: 'New canvas' })).toHaveCSS('border-radius', '23px')
    const manifest = await (await request.get(origin + '/assets/scena.webmanifest')).json()
    expect(manifest.icons[0].src).toBe(light)
  }, css)
})

for (const css of [false, true]) {
  test(`serves responsive brand assets ${css ? 'with CSS' : 'without CSS'}`, async ({ page, request }, info) => {
    const entry = info.outputPath('orbit', 'theme.json')
    cpSync(dirname(orbit), dirname(entry), { recursive: true })
    if (!css) {
      const config = JSON.parse(readFileSync(entry, 'utf8'))
      delete config.css
      writeFileSync(entry, JSON.stringify(config))
    }
    await withHosted(request, async (origin, preview) => {
      await page.emulateMedia({ colorScheme: 'light' })
      const stylesheets: string[] = []
      page.on('request', req => { if (req.url().endsWith('/assets/instance.css')) stylesheets.push(req.url()) })
      const shell = await page.goto(origin)
      if (!css) expect(shell!.headers()['content-security-policy']).toContain("font-src 'self';")
      const header = page.getByRole('link', { name: 'Orbit · Home' })
      const logo = header.locator('.catalog-logo')
      await expect(logo).toBeVisible()
      const light = await logo.getAttribute('src')
      expect(light).toMatch(/^\/assets\/brand-[a-f0-9]{64}\.svg$/)
      await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
      expect(await page.locator('link[href="/assets/instance.css"]').count()).toBe(css ? 1 : 0)
      const image = await request.get(origin + light)
      expect(image.headers()['content-type']).toBe('image/svg+xml')
      expect(image.headers()['content-security-policy']).toContain('sandbox')
      expect(image.headers()['x-content-type-options']).toBe('nosniff')
      expect(image.headers()['cache-control']).toBe('no-store')
      expect((await request.get(preview + light)).status()).toBe(404)
      expect((await request.get(origin + '/assets/theme.json')).status()).toBe(404)
      expect((await request.get(origin + '/assets/orbit.svg')).status()).toBe(404)
      const manifest = await (await request.get(origin + '/assets/scena.webmanifest')).json()
      const icon = manifest.icons[0].src
      expect(icon).toMatch(/^\/assets\/brand-[a-f0-9]{64}\.png$/)
      expect((await request.get(origin + icon)).headers()['content-type']).toBe('image/png')
      await page.getByRole('button', { name: /^Color theme/ }).click()
      await page.getByRole('menuitemradio', { name: 'Dark' }).click()
      await expect(logo).not.toHaveAttribute('src', light!)
      await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
      await page.setViewportSize({ width: 390, height: 844 })
      await expect(logo).toBeHidden()
      await expect(header.getByRole('img')).toHaveAttribute('src', icon)
      await expect(header.getByRole('img')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
      const slides = await page.goto(origin + '/slides/00000000-0000-4000-8000-000000000000')
      if (!css) expect(slides!.headers()['content-security-policy']).toContain('img-src data: blob:;')
      await expect(page.locator('link[rel="icon"]').first()).toHaveAttribute('href', css ? icon : /^data:image\/png;base64,/)
      await page.evaluate(async () => {
        const image = new Image()
        image.src = document.querySelector<HTMLLinkElement>('link[rel="icon"]')!.href
        await image.decode()
      })
      const embed = await page.goto(preview + '/preview/embed-provider?url=https://www.youtube-nocookie.com/embed/abc')
      if (css) {
        await expect(page.locator('link[rel="icon"]').first()).toHaveAttribute('href', /^data:image\/png;base64,/)
      } else {
        expect(stylesheets).toEqual([])
        expect(embed!.headers()['content-security-policy']).not.toMatch(/font-src|img-src/)
        expect((await request.get(origin + '/assets/instance.css')).status()).toBe(404)
      }
      await expect(page.locator('[href^="/assets/brand-"]')).toHaveCount(0)
    }, entry)
  })
}

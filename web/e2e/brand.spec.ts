import { expect, test } from '@playwright/test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withBoard } from './canvas-fixture'

const name = 'North<&>' + 'LongName'.repeat(9)
const colors = { light: { action: '#164778', onAction: '#ffffff' }, dark: { action: '#a4d6ff', onAction: '#102135' } }
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8AAQv8BD/kD/YURmXYAAAAASUVORK5CYII=', 'base64')
const html = '<!doctype html><style>body{background:#44aa66;color:#181818}</style><h1>Authored colors</h1>'

for (const branded of [false, true]) {
  test(`instance ${branded ? 'brand' : 'default'} on catalog, review and canvas`, async ({ page, request }, info) => {
    const dir = mkdtempSync(join(tmpdir(), 'scena-brand-'))
    const config = join(dir, 'brand.json')
    writeFileSync(join(dir, 'mark.png'), png)
    writeFileSync(config, JSON.stringify({ version: 1, default: { name, mark: 'mark.png', ...colors } }))
    const label = branded ? name : 'Scena'
    try {
      await withBoard(request, async (origin, board) => {
        const published = await request.post(origin + '/api/publish', { data: { title: 'Prototype', html } })
        expect(published.ok()).toBe(true)
        const { review_id: review } = await published.json()
        const seed = await request.post(origin + '/api/boards/' + board.id, { data: {
          version: board.version,
          put: [{ id: 'first', kind: 'artifact', review, x: 0, y: 0, w: 400, h: 300 },
            { id: 'second', kind: 'artifact', review, x: 460, y: 0, w: 375, h: 300 },
            { id: 'drawing', kind: 'rect', x: 0, y: 360, w: 100, h: 60 }],
        } })
        expect(seed.ok()).toBe(true)
        await page.emulateMedia({ colorScheme: 'light' })
        await page.setViewportSize({ width: 1280, height: 820 })
        const response = await page.goto(origin)
        expect(response!.headers()['content-security-policy']).toContain("style-src 'self'")
        await expect(page).toHaveTitle(label)
        const nav = page.getByRole('link', { name: label + ' · All artifacts' })
        await expect(nav.getByRole('img')).toBeVisible()
        if (branded) {
          const mark = nav.getByRole('img')
          await expect(mark).toHaveAttribute('src', /^data:image\/png;base64,/)
          await expect.poll(() => mark.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(2)
          await expect(page.locator('link[rel="icon"]')).toHaveCount(1)
          await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^data:image\/png;base64,/)
        }
        await page.screenshot({ path: info.outputPath('catalog-desktop.png') })
        await page.goto(origin + '/reviews/' + review)
        await expect(page).toHaveTitle('Prototype · ' + label)
        await expect(page.frameLocator('iframe').locator('body')).toHaveCSS('background-color', 'rgb(68, 170, 102)')
        await expect(page.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts')
        await page.goto(origin + '/boards/' + board.id)
        const root = page.locator('html')
        const stage = page.locator('.canvas-stage')
        const action = () => root.evaluate(el => getComputedStyle(el).getPropertyValue('--margin-action').trim())
        await expect.poll(action).toBe(branded ? colors.light.action : '#593628')
        await expect(page.getByRole('link', { name: label + ' catalog' })).toBeVisible()
        await expect(stage).toHaveCSS('background-color', 'rgb(250, 249, 246)')
        const drawing = page.locator('[data-object="drawing"] rect').last()
        await expect(drawing).toHaveCSS('stroke', 'rgb(89, 54, 40)')
        const add = page.getByRole('button', { name: 'Add artifact', exact: true }).first()
        if (branded) await expect(add).toHaveCSS('background-color', 'rgb(22, 71, 120)')
        await page.screenshot({ path: info.outputPath('canvas-desktop-light.png') })
        await page.getByRole('button', { name: /^Color theme/ }).click()
        await page.getByRole('menuitemradio', { name: 'Dark' }).click()
        await expect.poll(action).toBe(branded ? colors.dark.action : '#f1b18d')
        await expect(stage).toHaveCSS('background-color', 'rgb(33, 30, 27)')
        await expect(drawing).toHaveCSS('stroke', 'rgb(241, 177, 141)')
        const frames = page.locator('.canvas-artifact iframe')
        await expect(frames).toHaveCount(2)
        for (const frame of await frames.all()) {
          await expect(frame.contentFrame().locator('body')).toHaveCSS('background-color', 'rgb(68, 170, 102)')
        }
        await page.setViewportSize({ width: 390, height: 844 })
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
        await page.screenshot({ path: info.outputPath('canvas-phone-dark.png') })

        // Exercise the authenticated SPA sign-in gate with a deterministic provider
        // response. The Rust login page has its own renderer regression.
        await page.route(origin + '/', async route => {
          const response = await route.fetch()
          const body = (await response.text()).replace('content="hosted"', 'content="authenticated"')
          await route.fulfill({ response, body })
        })
        await page.route(origin + '/api/auth/session', route => route.fulfill({ json: {
          authenticated: false, providers: [{ id: 'fixture', label: 'Example identity provider', login_url: '/auth/login/fixture' }],
        } }))
        await page.goto(origin)
        await expect(page.getByRole('img', { name: label, exact: true })).toBeVisible()
        const signIn = page.getByRole('link', { name: 'Continue with Example identity provider' })
        await expect(signIn).toHaveCSS('background-color', branded ? 'rgb(164, 214, 255)' : 'rgb(241, 177, 141)')
        await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
        await page.screenshot({ path: info.outputPath('login-phone-dark.png') })
        await page.setViewportSize({ width: 1280, height: 820 })
        await page.screenshot({ path: info.outputPath('login-desktop-dark.png') })
        await page.route(origin + '/api/auth/session', route => route.fulfill({ json: { authenticated: false, providers: [] } }))
        await page.setViewportSize({ width: 320, height: 720 })
        await page.reload()
        const description = page.getByText('Ask your ' + label + ' administrator to configure sign-in.')
        await expect(description).toBeVisible()
        expect(await description.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
      }, branded ? config : undefined)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

test('catalog errors and selected frame titles stay legible', async ({ page, request }) => {
  const dir = mkdtempSync(join(tmpdir(), 'scena-brand-'))
  const config = join(dir, 'brand.json')
  writeFileSync(config, JSON.stringify({ version: 1, default: {
    name, ...colors, light: { action: '#757575', onAction: '#000000' },
  } }))
  try {
    await withBoard(request, async (origin, board) => {
      await page.emulateMedia({ colorScheme: 'light' })
      await page.route(origin + '/api/reviews', route => route.fulfill({ status: 503 }))
      await page.route(origin + '/api/publish', route => route.fulfill({ status: 400, body: 'Publish rejected' }))
      await page.goto(origin)
      const listError = page.getByText('Could not load HTML artifacts.')
      await expect(listError).toBeVisible()
      await page.locator('input[type=file]').setInputFiles({ name: 'prototype.html', mimeType: 'text/html', buffer: Buffer.from(html) })
      const publishError = page.getByRole('alert').filter({ hasText: 'Publish rejected' })
      await expect(publishError).toBeVisible()
      for (const error of [listError, publishError]) {
        // This accepted action color has less than 4.5:1 contrast on paper.
        // Errors keep the same rust color for every brand.
        await expect(error).toHaveCSS('color', 'rgb(174, 66, 30)')
      }
      expect((await request.post(origin + '/api/boards/' + board.id, { data: {
        version: board.version, put: [{ id: 'start', kind: 'frame', text: 'Opening', x: 0, y: 0, w: 640, h: 360 }],
      } })).ok()).toBe(true)
      await page.goto(origin + '/boards/' + board.id)
      await page.locator('button.canvas-frame-title').click()
      await expect(page.locator('.canvas-frame[data-selected] .canvas-frame-title')).toHaveCSS('color', 'rgb(91, 91, 91)')
    }, config)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

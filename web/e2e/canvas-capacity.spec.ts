import { expect, test } from '@playwright/test'
import type { Board, CanvasObject } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

test('accepts a near-capacity board and culls distant marks', async ({ page, request }) => {
  test.setTimeout(90000)
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const items: CanvasObject[] = Array.from({ length: 4096 }, (_, i) => ({
      id: 'object-' + i, kind: i >= 100 && i < 1100 ? 'note' : 'rect',
      x: 100 + i * 300, y: 150, w: 100, h: 90,
      ...(i >= 100 && i < 1100 ? { text: 'a'.repeat(16_000) } : {}),
    }))
    const seeded = await request.post(api, { data: { version: board.version, put: items }, timeout: 60000 })
    expect(seeded.status()).toBe(200)
    const snapshot = await seeded.json() as Board
    expect(snapshot.objects).toHaveLength(4096)
    expect((await request.post(api, { data: { version: snapshot.version, put: [{ ...items[0], id: 'over-limit' }] } })).ok()).toBe(false)
    const oversized = items.slice(0, 50).map(item => ({ ...item, kind: 'note', text: 'z'.repeat(16_000) }))
    expect((await request.post(api, { data: { version: snapshot.version, put: oversized }, timeout: 60000 })).ok()).toBe(false)
    await page.goto(origin + '/boards/' + board.id)
    await expect(page.locator('[data-object="object-0"][data-kind="rect"]')).toBeVisible({ timeout: 30000 })
    await expect(page.getByText(/^0\.\d+%$/)).toBeVisible()
    const presence = await request.post(api + '/presence', { data: { session: 'capacity-check',
      camera: { x: 0, y: 0, zoom: .00005 }, selection: items.map(item => item.id) } })
    expect(presence.ok()).toBe(true)
    await page.locator('.canvas-stage').evaluate(element => {
      const bounds = element.getBoundingClientRect()
      element.dispatchEvent(new WheelEvent('wheel', { deltaY: -4600, clientX: bounds.x + bounds.width / 2,
        clientY: bounds.y + bounds.height / 2, cancelable: true }))
    })
    await expect.poll(() => page.locator('g[data-kind="rect"]').count(), { timeout: 15000 }).toBeLessThan(32)
    expect(await page.locator('g[data-kind="rect"]').count()).toBeGreaterThan(0)
    expect(await page.locator('article.canvas-note').count()).toBe(0)
    const before = await page.locator('g[data-kind="rect"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-object')))
    await page.locator('.canvas-stage').evaluate(element => {
      element.dispatchEvent(new WheelEvent('wheel', { deltaX: 600, cancelable: true }))
    })
    await expect.poll(async () => page.locator('g[data-kind="rect"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-object')))).not.toEqual(before)
    expect((await (await request.get(api, { timeout: 60000 })).json() as Board).objects).toHaveLength(4096)
  })
})

test('stores a 4k PNG while decoding a viewport-sized interactive preview', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    await page.goto(origin + '/boards/' + board.id)
    const png = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 4096
      canvas.height = 4096
      const context = canvas.getContext('2d')!
      context.fillStyle = '#eddacf'
      context.fillRect(0, 0, 4096, 4096)
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!), 'image/png'))
      return Array.from(new Uint8Array(await blob.arrayBuffer()))
    })
    const input = page.getByLabel('Choose images')
    await input.setInputFiles({ name: 'large.png', mimeType: 'image/png', buffer: Buffer.from(png) })
    await expect.poll(async () => (await (await request.get(api)).json() as Board).objects.some(item => item.kind === 'image')).toBe(true)
    const saved = (await (await request.get(api)).json() as Board).objects.find(item => item.kind === 'image')!
    const response = await request.get(api + '/images/' + saved.image)
    const bytes = await response.body()
    expect(bytes.readUInt32BE(16)).toBe(4096)
    expect(bytes.readUInt32BE(20)).toBe(4096)
    const bitmap = page.locator('canvas[aria-label="Canvas image"]')
    await expect.poll(async () => bitmap.evaluate(element => (element as HTMLCanvasElement).width)).toBeLessThanOrEqual(1024)
  })
})

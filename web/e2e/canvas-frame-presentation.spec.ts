import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { PDFDocument } from 'pdf-lib'
import { chooseTool, withBoard } from './canvas-fixture'
import type { Board, CanvasObject } from '../src/canvas/model'

const first: CanvasObject = { id: 'slide-a', kind: 'frame', x: 0, y: 0, w: 640, h: 360, text: 'Opening', slide_order: 0 }
const second: CanvasObject = { id: 'slide-b', kind: 'frame', x: 740, y: 0, w: 640, h: 360, text: 'Closing', slide_order: 1 }
const content: CanvasObject[] = [
  { id: 'opening', kind: 'text', x: 40, y: 40, w: 300, h: 80, text: 'Opening statement', frame: first.id, font_size: 24 },
  { id: 'reveal', kind: 'note', x: 280, y: 140, w: 220, h: 120, text: 'A revealed note', frame: first.id, reveal_step: 2 },
  { id: 'ending', kind: 'rect', x: 50, y: 50, w: 400, h: 240, text: 'Final slide', frame: second.id, filled: true, color: '#ae421e' },
]

test('presents native frames, reveals, notes, and downloadable PowerPoint', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    expect((await request.post(api, { data: { version: board.version, put: [first, second, ...content] } })).ok()).toBeTruthy()
    await page.setViewportSize({ width: 1200, height: 800 })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Present', exact: true }).click()
    const player = page.getByRole('dialog', { name: 'Frame presentation' })
    const stage = player.locator('.presentation-fit')
    await expect(stage.getByText('Opening statement')).toBeVisible()
    await player.getByRole('button', { name: 'Fullscreen', exact: true }).click()
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(true)
    await page.keyboard.press('Escape')
    await expect.poll(() => page.evaluate(() => !!document.fullscreenElement)).toBe(false)
    await expect(player).toBeVisible()
    await expect(stage.getByText('A revealed note')).toHaveCount(0)
    await player.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(stage.getByText('A revealed note')).toBeVisible()
    await player.getByRole('button', { name: 'Next', exact: true }).click()
    await expect(stage.locator('.canvas-shape-label').getByText('Final slide')).toBeVisible()
    await player.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(stage.getByText('A revealed note')).toBeVisible()
    await player.getByRole('button', { name: 'Back', exact: true }).click()
    await expect(stage.getByText('A revealed note')).toHaveCount(0)
    await player.getByRole('button', { name: 'Presenter notes', exact: true }).click()
    await player.getByRole('textbox', { name: 'Private notes' }).fill('Do not export me')
    const stored = await (await request.get(api)).json() as Board
    expect(JSON.stringify(stored)).not.toContain('Do not export me')
    await player.getByRole('button', { name: 'Close presenter notes' }).click()
    await player.getByText('More', { exact: true }).click()
    const download = page.waitForEvent('download')
    await player.getByRole('button', { name: 'Export PPTX' }).click()
    const file = await download
    expect(file.suggestedFilename()).toBe('Canvas QA.pptx')
    expect(await file.failure()).toBeNull()
    await expect(player.locator('.frame-export-stage')).toHaveCount(0)
    const powerpoint = await readFile((await file.path())!)
    expect(powerpoint.subarray(0, 2).toString()).toBe('PK')
    expect(powerpoint.length).toBeGreaterThan(10000)
    const pdfDownload = page.waitForEvent('download')
    await player.getByRole('button', { name: 'Export PDF' }).click()
    const pdf = await pdfDownload
    expect(pdf.suggestedFilename()).toBe('Canvas QA.pdf')
    const pdfDocument = await PDFDocument.load(await readFile((await pdf.path())!))
    expect(pdfDocument.getPageCount()).toBe(2)
    await expect(player.locator('.frame-export-stage')).toHaveCount(0)
    await player.getByText('More', { exact: true }).click()
    await player.getByRole('button', { name: 'Slides', exact: true }).click()
    await player.getByRole('button', { name: 'Move slides down' }).click()
    await expect.poll(async () => {
      const saved = await (await request.get(api)).json() as Board
      return saved.objects.find(item => item.id === first.id)?.slide_order
    }).toBe(1)
    await player.getByRole('button', { name: 'Exit presentation' }).click()
    await page.keyboard.press('Alt+a')
    await expect.poll(async () => {
      const saved = await (await request.get(api)).json() as Board
      return saved.objects.filter(item => item.kind === 'frame').length
    }).toBe(3)
    await page.getByRole('button', { name: 'Present', exact: true }).click()
    await player.getByRole('button', { name: 'Slides', exact: true }).click()
    await player.getByRole('button', { name: 'Layouts', exact: true }).click()
    await player.getByRole('button', { name: /Two-column comparison/ }).click()
    await expect(stage.locator('.canvas-text-content').getByText('Compare two approaches')).toBeVisible()
    await player.getByRole('button', { name: 'Layouts', exact: true }).click()
    await player.getByRole('button', { name: 'Save personal layout' }).click()
    await expect(player.getByLabel('Layout category')).toHaveValue('Personal')
    await player.getByRole('button', { name: 'Save shared layout' }).click()
    await expect(player.getByLabel('Layout category')).toHaveValue('Shared')
    await expect.poll(async () => {
      const saved = await (await request.get(api)).json() as Board
      return saved.objects.filter(item => item.kind === 'frame' && item.slide_template).length
    }).toBe(1)
  })
})

test('synchronizes slides, rejects unpaired controls and uses a paired phone remote', async ({ browser, page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    expect((await request.post(api, { data: { version: board.version, put: [first, second, ...content] } })).ok()).toBeTruthy()
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Present', exact: true }).click()
    const player = page.getByRole('dialog', { name: 'Frame presentation' })
    await player.getByText('More', { exact: true }).click()
    await player.getByRole('button', { name: 'Start live presentation' }).click()
    await player.getByRole('button', { name: 'Pair phone remote' }).click()
    const link = await player.getByRole('textbox', { name: 'Pairing link' }).inputValue()
    const url = new URL(link)
    const target = url.searchParams.get('remote')!
    await expect.poll(async () => {
      const people = await (await request.get(api + '/presence')).json()
      return people.find((person: { session: string }) => person.session === target)?.presentation?.pair_id
    }).toBe(url.searchParams.get('pair'))
    const presence = await (await request.get(api + '/presence')).json()
    expect(JSON.stringify(presence)).not.toContain(url.hash.slice(1))
    expect((await request.post(api + '/presence', { data: { session: 'unpaired', controller: { id: 'bad-command', target, pair_key: '00000000-0000-4000-8000-000000000000', action: 'next' } } })).status()).toBe(403)
    const phone = await browser.newPage({ viewport: { width: 390, height: 844 } })
    try {
      await phone.goto(link)
      await phone.getByRole('button', { name: 'Next slide or reveal' }).click()
      await expect(player.locator('.presentation-fit').getByText('A revealed note')).toBeVisible()
      await phone.getByRole('button', { name: 'Next slide or reveal' }).click()
      await expect(player.locator('.presentation-fit').locator('.canvas-shape-label').getByText('Final slide')).toBeVisible()
      await player.getByRole('button', { name: 'Disconnect phone remote' }).click()
      await expect(player.getByRole('textbox', { name: 'Pairing link' })).toHaveCount(0)
      await expect(phone.getByRole('button', { name: 'Next slide or reveal' })).toBeDisabled()
      await expect.poll(async () => (await request.post(api + '/presence', { data: { session: 'old-pair', controller: { id: 'old-command', target, pair_key: url.hash.slice(1), action: 'back' } } })).status()).toBe(403)
    } finally { await phone.close() }
  })
})

test('laser pointer is ephemeral and transfers through board presence', async ({ browser, page, request }) => {
  await withBoard(request, async (origin, board) => {
    const url = origin + '/boards/' + board.id
    const other = await browser.newPage()
    try {
      await page.goto(url)
      await other.goto(url)
      await chooseTool(page, 'Laser pointer')
      const stage = (await page.getByRole('main', { name: 'Canvas workspace' }).boundingBox())!
      await page.mouse.move(stage.x + 200, stage.y + 120)
      await page.mouse.move(stage.x + 350, stage.y + 220, { steps: 12 })
      await expect(page.locator('.canvas-laser-layer circle')).toBeVisible()
      await expect(other.locator('.canvas-laser-layer circle')).toBeVisible()
      await expect(page.locator('.canvas-laser-layer circle')).toHaveCount(0, { timeout: 3000 })
      await expect(other.locator('.canvas-laser-layer circle')).toHaveCount(0, { timeout: 3000 })
      const saved = await (await request.get(origin + '/api/boards/' + board.id)).json() as Board
      expect(saved.version).toBe(board.version)
      expect(saved.objects).toEqual([])
    } finally { await other.close() }
  })
})

test('admits spotlighted viewers and shares raised hands and slide laser trails', async ({ browser, page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    expect((await request.post(api, { data: { version: board.version, put: [first, second, ...content] } })).ok()).toBeTruthy()
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Present', exact: true }).click()
    const player = page.getByRole('dialog', { name: 'Frame presentation' })
    await player.getByText('More', { exact: true }).click()
    await player.getByRole('button', { name: 'Start live presentation' }).click()
    await player.getByLabel('Require admission').check()
    await player.getByLabel('Spotlight presentation').check()
    const guest = await browser.newPage()
    try {
      await guest.goto(origin + '/boards/' + board.id)
      await guest.getByRole('button', { name: /Join live presentation from/ }).click()
      const watching = guest.getByRole('dialog', { name: 'Frame presentation' })
      await expect(watching.getByText('Waiting for the presenter to admit you.')).toBeVisible()
      await expect(watching.locator('.presentation-fit').getByText('Opening statement')).toHaveCount(0)
      await player.getByRole('button', { name: 'Admit', exact: true }).click()
      await expect(watching.locator('.presentation-fit').getByText('Opening statement')).toBeVisible()
      await player.getByRole('button', { name: 'Next', exact: true }).click()
      await expect(watching.locator('.presentation-fit').getByText('A revealed note')).toBeVisible()
      await watching.getByText('More', { exact: true }).click()
      await watching.getByRole('button', { name: 'Raise hand', exact: true }).click()
      await expect(player.locator('.frame-raised-hand')).toBeVisible()
      await watching.getByRole('button', { name: 'Lower hand', exact: true }).click()
      await expect(player.locator('.frame-raised-hand')).toHaveCount(0)
      await player.getByText('More', { exact: true }).click()
      await watching.getByText('More', { exact: true }).click()
      await page.keyboard.press('k')
      const box = (await player.locator('.presentation-fit').boundingBox())!
      await page.mouse.move(box.x + box.width * .35, box.y + box.height * .45)
      await page.mouse.move(box.x + box.width * .55, box.y + box.height * .55, { steps: 10 })
      await expect(watching.locator('.canvas-laser-layer circle')).toBeVisible()
      await expect(watching.locator('.canvas-laser-layer circle')).toHaveCount(0)
      await player.getByText('More', { exact: true }).click()
      await player.getByRole('button', { name: 'Remove', exact: true }).click()
      await expect(watching.getByText('Waiting for the presenter to admit you.')).toBeVisible()
      await expect(watching.getByText('A revealed note')).toHaveCount(0)
    } finally { await guest.close() }
  })
})

test('frame slides preserve the authored viewport and render interactive HTML thumbnails', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const published = await request.post(origin + '/api/publish', { data: {
      title: 'Interactive example',
      html: '<!doctype html><button onclick="this.textContent=\'Changed\'">Interact</button>',
    } })
    expect(published.ok()).toBeTruthy()
    const { review_id: review } = await published.json()
    const placement: CanvasObject = { id: 'interactive', kind: 'artifact', review, frame: first.id, x: 140, y: 80, w: 360, h: 240 }
    expect((await request.post(origin + '/api/boards/' + board.id, { data: { version: board.version, put: [first, placement] } })).ok()).toBeTruthy()
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Present', exact: true }).click()
    const player = page.getByRole('dialog', { name: 'Frame presentation' })
    const preview = player.locator('.presentation-fit').frameLocator('iframe')
    await expect(preview.getByRole('button', { name: 'Interact' })).toBeVisible()
    expect(await preview.locator('body').evaluate(() => [innerWidth, innerHeight])).toEqual([360, 240])
    await preview.getByRole('button', { name: 'Interact' }).click()
    await expect(preview.getByRole('button', { name: 'Changed' })).toBeVisible()
    await player.getByRole('button', { name: 'Slides', exact: true }).click()
    const thumbnail = player.locator('.frame-slide-list').frameLocator('iframe')
    await expect(thumbnail.getByText('Interact')).toBeVisible()
    await expect(player.locator('.frame-slide-list iframe')).toHaveAttribute('inert', '')
  })
})

test('publishes a separate, revocable slide-only snapshot with a download preference', async ({ browser, page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const hidden: CanvasObject = { id: 'skipped-private-slide', kind: 'frame', x: 1480, y: 0, w: 640, h: 360, slide_skip: true, text: 'Private slide' }
    expect((await request.post(api, { data: { version: board.version,
      put: [first, second, hidden, ...content,
        { id: 'private-thread', kind: 'thread', x: 4, y: 4, w: 24, h: 24, messages: [{ name: 'Owner', text: 'private comment' }] }] } })).ok()).toBeTruthy()
    await page.setViewportSize({ width: 1200, height: 800 })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Present', exact: true }).click()
    const player = page.getByRole('dialog', { name: 'Frame presentation' })
    await player.getByText('More', { exact: true }).click()
    let releaseWrite!: () => void
    const delayedWrite = new Promise<void>(resolve => { releaseWrite = resolve })
    await page.route(api, async route => {
      if (route.request().method() === 'POST') await delayedWrite
      return route.continue()
    })
    try {
      await player.getByLabel('Allow viewers to export').uncheck()
      await expect(player.getByRole('button', { name: 'Publish slide link' })).toBeDisabled()
    } finally { releaseWrite() }
    await expect.poll(async () => ((await (await request.get(api)).json()) as Board).objects.some(item => item.slide_no_download)).toBe(true)
    await expect(player.getByRole('button', { name: 'Publish slide link' })).toBeEnabled()
    await player.getByRole('button', { name: 'Publish slide link' }).click()
    const link = player.getByLabel('Read-only slide link')
    await expect(link).toBeVisible({ timeout: 30_000 })
    const address = new URL(await link.inputValue())
    expect(address.pathname).toMatch(/^\/slides\/[a-f0-9-]+$/)
    expect(address.hash).toMatch(/^#[a-f0-9]{64}$/)
    const headers = { 'X-Scena-Slides': address.hash.slice(1) }
    const published = origin + '/api' + address.pathname
    expect((await request.get(published)).status()).toBe(404)
    const response = await request.get(published, { headers })
    expect(response.ok()).toBeTruthy()
    expect(response.headers()['cache-control']).toBe('no-store')
    const data = await response.json() as { deck: { slides: string[][] }, allow_download: boolean }
    expect(data.allow_download).toBe(false)
    expect(data.deck.slides.map(slide => slide.length)).toEqual([2, 1])
    expect(data.deck.slides[0]![0]).not.toBe(data.deck.slides[0]![1])
    expect(JSON.stringify(data)).not.toContain('private comment')
    expect(JSON.stringify(data)).not.toContain(hidden.id)
    expect((await request.delete(api + '/slides')).status()).toBe(403)
    const guest = await browser.newContext()
    try {
      const viewer = await guest.newPage()
      const reads: string[] = []
      viewer.on('request', event => reads.push(event.url()))
      await viewer.goto(address.href)
      const image = viewer.locator('.published-slide-image img')
      await expect(image).toBeVisible()
      await expect(image).toHaveAttribute('src', data.deck.slides[0]![0]!)
      await viewer.getByRole('button', { name: 'Next' }).click()
      await expect(image).toHaveAttribute('src', data.deck.slides[0]![1]!)
      await viewer.getByRole('button', { name: 'Next' }).click()
      await expect(image).toHaveAttribute('src', data.deck.slides[1]![0]!)
      await expect(viewer.getByRole('button', { name: 'Next' })).toBeDisabled()
      await expect(viewer.getByRole('button', { name: 'Export PDF' })).toHaveCount(0)
      expect(reads.some(url => /\/api\/(boards|reviews)\//.test(url))).toBe(false)
      const host = createServer((_, response) => {
        response.setHeader('Content-Type', 'text/html')
        response.end('<iframe src="' + address.href + '" title="Embedded presentation" allowfullscreen></iframe>')
      }).listen(0, '127.0.0.1')
      await once(host, 'listening')
      const listening = host.address()
      if (!listening || typeof listening === 'string') throw Error('No embed host')
      const embedder = await guest.newPage()
      try {
        await embedder.goto('http://127.0.0.1:' + listening.port)
        const embedded = embedder.frameLocator('iframe')
        await expect(embedded.locator('.published-slide-image img')).toBeVisible()
        await embedded.getByRole('button', { name: 'Next' }).click()
        await expect(embedded.locator('.published-slide-image img')).toHaveAttribute('src', data.deck.slides[0]![1]!)
      } finally { await embedder.close(); host.close() }
      await player.getByRole('button', { name: 'Revoke slide link' }).click()
      await expect(viewer.getByRole('status')).toContainText('unavailable', { timeout: 12_000 })
      expect((await request.get(published, { headers })).status()).toBe(404)
      await expect(image).toHaveCount(0)
      await player.getByLabel('Allow viewers to export').check()
      await expect.poll(async () => ((await (await request.get(api)).json()) as Board).objects.some(item => item.slide_no_download)).toBe(false)
      await player.getByRole('button', { name: 'Publish slide link' }).click()
      await expect(link).toBeVisible({ timeout: 30_000 })
      await viewer.goto(await link.inputValue())
      const downloading = viewer.waitForEvent('download')
      await viewer.getByRole('button', { name: 'Export PDF' }).click()
      const downloaded = await downloading
      const pdf = await PDFDocument.load(await readFile((await downloaded.path())!))
      expect(pdf.getPageCount()).toBe(2)
    } finally { await guest.close() }
  })
})

test.describe('touch presentation controls', () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } })

  test('keeps slide layout controls large enough to tap', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const api = origin + '/api/boards/' + board.id
      expect((await request.post(api, { data: { version: board.version, put: [first] } })).ok()).toBeTruthy()
      await page.goto(origin + '/boards/' + board.id)
      await page.getByRole('button', { name: 'Present', exact: true }).tap()
      const player = page.getByRole('dialog', { name: 'Frame presentation' })
      await player.getByRole('button', { name: 'Slides', exact: true }).tap()
      const layouts = player.getByRole('button', { name: 'Layouts', exact: true })
      await expect(layouts).toHaveCSS('min-height', '44px')
      await layouts.tap()
      await expect(player.getByRole('button', { name: 'Save personal layout' })).toHaveCSS('min-height', '44px')
    })
  })
})

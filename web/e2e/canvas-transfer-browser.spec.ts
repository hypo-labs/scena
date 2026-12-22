import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { Board } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

test('inserts an editable Mermaid diagram and round-trips exported PNG', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const boardUrl = origin + '/api/boards/' + initial.id
    const current = async () => (await (await request.get(boardUrl)).json()) as Board
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(origin + '/boards/' + initial.id)
    await expect(page.getByRole('navigation', { name: 'Canvas tools' })).toBeVisible()
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Mermaid diagram', exact: true }).click()
    const mermaid = page.getByRole('dialog', { name: 'Mermaid diagram' })
    await mermaid.getByRole('textbox', { name: 'Mermaid source' }).fill('flowchart LR\n A[Design] --> B{Approved?}\n B -->|Yes| C[Build]')
    await mermaid.getByRole('button', { name: 'Preview', exact: true }).click()
    await expect(mermaid.getByText(/editable elements/)).toBeVisible({ timeout: 20000 })
    await mermaid.getByRole('button', { name: 'Insert diagram' }).click()
    await expect.poll(async () => (await current()).objects.some(item => item.text === 'Design')).toBe(true)
    const before = await current()
    expect(before.objects.some(item => item.kind === 'arrow' && item.from && item.to)).toBe(true)
    await page.getByRole('navigation', { name: 'Canvas tools' }).getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Export drawing', exact: true }).click()
    const exportDialog = page.getByRole('dialog', { name: 'Export drawing' })
    await exportDialog.getByLabel('Format').selectOption('png')
    await exportDialog.getByLabel('Embed editable drawing data').check()
    const downloaded = page.waitForEvent('download')
    await exportDialog.getByRole('button', { name: 'Download', exact: true }).click()
    const file = await downloaded
    expect(file.suggestedFilename()).toMatch(/\.png$/)
    expect((await readFile((await file.path())!)).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    await exportDialog.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('navigation', { name: 'Canvas tools' }).getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Import drawing', exact: true }).click()
    const importer = page.getByRole('dialog', { name: 'Import drawing' })
    await importer.locator('input[type=file]').setInputFiles({ name: 'scene.png', mimeType: 'image/png', buffer: await readFile((await file.path())!) })
    await expect(importer.getByText(/elements ready to import/)).toBeVisible()
    await importer.getByRole('button', { name: 'Insert drawing' }).click()
    await expect.poll(async () => (await current()).objects.length).toBe(before.objects.length * 2)
  })
})

test('edits independent stroke and fill, creates a library item, and inserts a chart', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const boardUrl = origin + '/api/boards/' + initial.id
    const current = async () => (await (await request.get(boardUrl)).json()) as Board
    await request.post(boardUrl, { data: { version: initial.version, put: [{ id: 'shape', kind: 'rect', x: 0, y: 0, w: 300, h: 160, text: 'Review' }] } })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(origin + '/boards/' + initial.id)
    const shape = page.locator('[data-kind="rect"][data-object="shape"]').first()
    await shape.click({ position: { x: 20, y: 20 } })
    await page.getByRole('group', { name: 'Selection tools' }).getByRole('button', { name: 'Style', exact: true }).click()
    const inspector = page.getByRole('region', { name: 'Selection inspector' })
    await inspector.getByRole('button', { name: 'Background #e03131' }).click()
    await inspector.getByLabel('Fill pattern').selectOption('hachure')
    await inspector.getByLabel('Sloppiness').selectOption('2')
    await expect.poll(async () => (await current()).objects[0]?.style).toMatchObject({ background: '#e03131', fill: 'hachure', roughness: 2 })
    await inspector.getByRole('button', { name: 'Close inspector' }).click()
    await page.getByRole('navigation', { name: 'Canvas tools' }).getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Drawing library', exact: true }).click()
    const library = page.getByRole('dialog', { name: 'Drawing library' })
    await library.getByLabel('Item name').fill('Review node')
    await library.getByRole('button', { name: 'Add selection' }).click()
    await library.getByRole('button', { name: /^Review node [0-9]+ elements$/ }).click()
    await expect.poll(async () => (await current()).objects.length).toBe(2)
    await page.getByRole('navigation', { name: 'Canvas tools' }).getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Data chart', exact: true }).click()
    const chart = page.getByRole('dialog', { name: 'Data chart' })
    await chart.getByLabel('Chart style').selectOption('line')
    await chart.getByRole('button', { name: 'Preview' }).click()
    await expect(chart.getByText(/editable elements/)).toBeVisible()
    await chart.getByRole('button', { name: 'Insert chart' }).click()
    await expect.poll(async () => (await current()).objects.some(item => item.text === 'Actual')).toBe(true)
  })
})

test('opens a drawing in a new canvas and undoes objects and background together', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const sourceApi = origin + '/api/boards/' + initial.id
    await request.post(sourceApi, { data: { version: initial.version, put: [{ id: 'original', kind: 'text', x: 0, y: 0, w: 100, h: 40, text: 'Original' }] } })
    await page.goto(origin + '/boards/' + initial.id)
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Import drawing', exact: true }).click()
    const importer = page.getByRole('dialog', { name: 'Import drawing' })
    const drawing = { type: 'excalidraw', version: 2, appState: { viewBackgroundColor: '#eeddcc' }, elements: [{ id: 'box', type: 'rectangle', x: 0, y: 0, width: 200, height: 140 }] }
    await importer.locator('input[type=file]').setInputFiles({ name: 'separate.excalidraw', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(drawing)) })
    await importer.getByLabel('Open in').selectOption('new')
    await importer.getByRole('button', { name: 'Open new canvas' }).click()
    await expect(page).not.toHaveURL(origin + '/boards/' + initial.id)
    const newId = new URL(page.url()).pathname.split('/').at(-1)
    const snapshot = async () => (await (await request.get(origin + '/api/boards/' + newId)).json()) as Board
    await expect.poll(async () => (await snapshot()).background).toBe('#eeddcc')
    expect((await snapshot()).objects).toHaveLength(1)
    expect(((await (await request.get(sourceApi)).json()) as Board).objects[0]?.id).toBe('original')
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(async () => (await snapshot()).objects.length).toBe(0)
    expect((await snapshot()).background).toBeUndefined()
  })
})

test('renders a real tiled PNG above forty megapixels with its board background', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    expect((await request.post(api, { data: { version: initial.version, background: '#eeddcc', put: [
      { id: 'box', kind: 'rect', x: 0, y: 0, w: 8600, h: 4800, color: '#ff0000', stroke: 6 },
      { id: 'seam', kind: 'rect', x: 8150, y: 200, w: 100, h: 100, style: { background: '#136a89' } },
    ] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Export drawing', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Export drawing' })
    await dialog.getByLabel('Format').selectOption('png')
    await dialog.getByLabel('Padding').fill('0')
    const decodes = await page.evaluateHandle(() => {
      const count = { value: 0 }
      const decode = HTMLImageElement.prototype.decode
      HTMLImageElement.prototype.decode = function () {
        if (this.src.startsWith('blob:')) count.value++
        return decode.call(this)
      }
      return count
    })
    const download = page.waitForEvent('download', { timeout: 60_000 })
    await dialog.getByRole('button', { name: 'Download', exact: true }).click()
    await dialog.getByRole('button', { name: 'Run in background' }).click()
    await expect(dialog).toBeHidden()
    const job = page.getByRole('region', { name: 'Background export' })
    await expect(job).toBeVisible()
    await page.getByRole('main', { name: 'Canvas workspace' }).focus()
    await page.keyboard.press('v')
    await expect(page.getByRole('main', { name: 'Canvas workspace' })).toBeFocused()
    const bytes = await readFile((await (await download).path())!)
    expect(bytes.readUInt32BE(16)).toBe(8600)
    expect(bytes.readUInt32BE(20)).toBe(4800)
    // Twenty 8 MiB bands, with at most two SVG decodes per band.
    expect(await decodes.evaluate(count => count.value)).toBeLessThanOrEqual(40)
    const pixels = await page.evaluate(async base64 => {
      const image = new Image(); image.src = 'data:image/png;base64,' + base64; await image.decode()
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1
      const context = canvas.getContext('2d')!
      const pixel = (x: number, y: number) => {
        context.drawImage(image, x, y, 1, 1, 0, 0, 1, 1)
        return Array.from(context.getImageData(0, 0, 1, 1).data)
      }
      return [pixel(3300, 3100), pixel(8191, 242), pixel(8192, 243)]
    }, bytes.toString('base64'))
    expect(pixels).toEqual([[238, 221, 204, 255], [19, 106, 137, 255], [19, 106, 137, 255]])
    await expect(job.getByText('Drawing exported.')).toBeVisible()
    await job.getByRole('button', { name: 'Dismiss export result' }).click()
    await expect(job).toBeHidden()
  })
})

test('previews an image-based Mermaid diagram locally and keeps its source on insertion', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    let uploads = 0
    page.on('request', req => { if (req.method() === 'POST' && req.url().endsWith('/images')) uploads++ })
    await page.goto(origin + '/boards/' + initial.id)
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Mermaid diagram', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Mermaid diagram' })
    const source = 'pie title Work\n  "Design" : 2\n  "Build" : 5'
    await dialog.getByLabel('Mermaid source').fill(source)
    await dialog.getByRole('button', { name: 'Preview' }).click()
    await expect(dialog.getByText(/image-based diagrams/)).toBeVisible({ timeout: 20_000 })
    await expect(dialog.locator('.canvas-transfer-preview image')).toBeVisible()
    expect(uploads).toBe(0)
    await dialog.getByRole('button', { name: 'Insert diagram' }).click()
    await expect.poll(async () => ((await (await request.get(origin + '/api/boards/' + initial.id)).json()) as Board).objects.find(item => item.kind === 'image')?.text).toBe(source)
    expect(uploads).toBe(1)
  })
})

test('recovers the active file handle after reload and saves changes with permission', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: async () => {
        return (await navigator.storage.getDirectory()).getFileHandle('session.excalidraw', { create: true })
      } })
    })
    const api = origin + '/api/boards/' + initial.id
    expect((await request.post(api, { data: { version: initial.version, put: [{ id: 'box', kind: 'rect', x: 0, y: 0, w: 100, h: 80 }] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    const openExport = async () => {
      await page.getByRole('button', { name: 'Insert', exact: true }).click()
      await page.getByRole('button', { name: 'Export drawing', exact: true }).click()
      return page.getByRole('dialog', { name: 'Export drawing' })
    }
    const first = await openExport()
    await first.getByRole('button', { name: 'Save as…', exact: true }).click()
    await expect(first.getByText('Saved session.excalidraw.')).toBeVisible()
    await page.reload()
    const dialog = await openExport()
    await expect(dialog.getByText('Active file: session.excalidraw')).toBeVisible()
    await dialog.getByRole('button', { name: 'Save active file' }).click()
    await expect(dialog.getByText('Saved session.excalidraw.')).toBeVisible()
    const saved = await page.evaluate(async () => JSON.parse(await (await (await navigator.storage.getDirectory()).getFileHandle('session.excalidraw')).getFile().then(file => file.text())))
    expect(saved.elements).toHaveLength(1)
    expect(saved.elements[0].id).toBe('box')
    await page.evaluate(() => {
      Object.defineProperty(FileSystemFileHandle.prototype, 'queryPermission', { configurable: true, value: async () => 'denied' })
      Object.defineProperty(FileSystemFileHandle.prototype, 'requestPermission', { configurable: true, value: async () => 'denied' })
    })
    const fallback = page.waitForEvent('download')
    await dialog.getByRole('button', { name: 'Save active file' }).click()
    expect((await fallback).suggestedFilename()).toBe('session.excalidraw')
    await expect(dialog.getByText('Downloaded a copy of the active file.')).toBeVisible()
  })
})

test('previews a legacy public library and confirms only selected items', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    await page.goto(origin + '/boards/' + initial.id)
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Drawing library', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Drawing library' })
    await expect(dialog.getByRole('link', { name: 'Browse public Excalidraw libraries' })).toHaveAttribute('href', 'https://libraries.excalidraw.com/')
    const payload = { type: 'excalidrawlib', version: 1, library: [[{ id: 'a', type: 'rectangle', x: 0, y: 0, width: 60, height: 60 }], [{ id: 'b', type: 'ellipse', x: 0, y: 0, width: 60, height: 60 }]] }
    await dialog.locator('input[type=file]').setInputFiles({ name: 'public.excalidrawlib', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)) })
    await expect(dialog.getByText('2 items ready to add')).toBeVisible()
    await expect(dialog.locator('.canvas-library-thumb img')).toHaveCount(2)
    await dialog.getByRole('checkbox', { name: 'Import Item 2' }).uncheck()
    await dialog.getByRole('button', { name: 'Add library items' }).click()
    await expect(dialog.getByRole('button', { name: 'Item 1 1 elements' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Item 2 1 elements' })).toHaveCount(0)
  })
})

test('exports exact frame bounds independently of the active selection', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    expect((await request.post(api, { data: { version: initial.version, put: [
      { id: 'frame', kind: 'frame', x: 10, y: 20, w: 300, h: 200, text: 'Detail' },
      { id: 'inner', kind: 'rect', frame: 'frame', x: 12, y: 30, w: 50, h: 50 },
      { id: 'outer', kind: 'text', x: 800, y: 800, w: 100, h: 50, text: 'Outside' },
    ] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Export drawing', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Export drawing' })
    await dialog.getByLabel('Format').selectOption('svg')
    await dialog.getByLabel('Area').selectOption('frame')
    await dialog.getByRole('combobox', { name: 'Frame', exact: true }).selectOption('frame')
    await dialog.getByLabel('Padding').fill('0')
    await expect(dialog.getByText('300 × 200 px')).toBeVisible()
    const download = page.waitForEvent('download')
    await dialog.getByRole('button', { name: 'Download', exact: true }).click()
    const svg = await readFile((await (await download).path())!, 'utf8')
    expect(svg).toContain('viewBox="10 20 300 200"')
    expect(svg).not.toContain('Outside')
    await page.reload()
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Export drawing', exact: true }).click()
    await expect(dialog.getByLabel('Format')).toHaveValue('svg')
    await expect(dialog.getByLabel('Padding')).toHaveValue('0')
  })
})

test('inserting a native drawing file does not make its source the active save destination', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, 'showOpenFilePicker', { configurable: true, value: async () => {
        const handle = await (await navigator.storage.getDirectory()).getFileHandle('source.excalidraw', { create: true })
        const writer = await handle.createWritable()
        await writer.write(JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'imported', type: 'rectangle', x: 0, y: 0, width: 100, height: 80 }] }))
        await writer.close()
        return [handle]
      } })
    })
    const api = origin + '/api/boards/' + initial.id
    expect((await request.post(api, { data: { version: initial.version, put: [{ id: 'original', kind: 'rect', x: 20, y: 20, w: 100, h: 80 }] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Import drawing', exact: true }).click()
    const importer = page.getByRole('dialog', { name: 'Import drawing' })
    await importer.getByRole('button', { name: 'Choose drawing file' }).click()
    await importer.getByRole('button', { name: 'Insert drawing' }).click()
    await expect.poll(async () => ((await (await request.get(api)).json()) as Board).objects.length).toBe(2)
    await expect(importer).toBeHidden()
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(async () => ((await (await request.get(api)).json()) as Board).objects.length).toBe(1)
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Export drawing', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Save active file' })).toHaveCount(0)
    const original = await page.evaluate(async () => JSON.parse(await (await (await navigator.storage.getDirectory()).getFileHandle('source.excalidraw')).getFile().then(file => file.text())))
    expect(original.elements[0].id).toBe('imported')
  })
})

test('keeps a new canvas when a concurrent edit wins during import', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    let createdApi: string | undefined
    await page.route(origin + '/api/boards/*', async route => {
      if (route.request().method() !== 'POST' || route.request().url().endsWith(initial.id)) return route.continue()
      createdApi = route.request().url()
      const snapshot = await (await request.get(createdApi)).json() as Board
      expect((await request.post(createdApi, { data: { version: snapshot.version, put: [{ id: 'collaborator', kind: 'rect', x: 0, y: 0, w: 100, h: 80 }] } })).ok()).toBe(true)
      return route.fulfill({ status: 409, body: 'Version conflict' })
    })
    await page.goto(origin + '/boards/' + initial.id)
    await page.getByRole('button', { name: 'Insert', exact: true }).click()
    await page.getByRole('button', { name: 'Import drawing', exact: true }).click()
    const importer = page.getByRole('dialog', { name: 'Import drawing' })
    await importer.getByLabel('Drawing JSON').fill(JSON.stringify({ type: 'excalidraw', version: 2, elements: [{ id: 'box', type: 'rectangle', x: 0, y: 0, width: 100, height: 80 }] }))
    await importer.getByLabel('Open in').selectOption('new')
    await importer.getByLabel('Canvas name').fill('Concurrent import')
    await importer.getByRole('button', { name: 'Open new canvas' }).click()
    await expect(importer.getByRole('alert')).toContainText('Could not confirm the import')
    expect(createdApi).toBeDefined()
    const saved = await request.get(createdApi!)
    expect(saved.ok()).toBe(true)
    expect((await saved.json()).objects).toMatchObject([{ id: 'collaborator' }])
  })
})

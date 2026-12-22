import { expect, test } from '@playwright/test'
import type { Board } from '../src/canvas/model'
import { chooseTool, withBoard } from './canvas-fixture'

async function command(page: import('@playwright/test').Page, label: string) {
  const workspace = page.getByRole('main', { name: 'Canvas workspace' })
  await workspace.focus(); await page.keyboard.press('Control+/')
  const palette = page.getByRole('dialog', { name: 'Command palette' })
  await palette.getByRole('button', { name: label, exact: true }).click()
}

test('sets a persistent next-mark style and creates a sized sticky note', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    const read = async () => (await (await request.get(api)).json()) as Board
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(origin + '/boards/' + initial.id)
    await chooseTool(page, 'Rectangle')
    await command(page, 'Next drawing style')
    const inspector = page.getByRole('region', { name: 'Next drawing style' })
    await inspector.getByRole('button', { name: 'Background #1971c2' }).click()
    await inspector.getByLabel('Fill pattern').selectOption('cross-hatch')
    await inspector.getByRole('button', { name: 'Close inspector' }).click()
    await page.mouse.move(340, 220); await page.mouse.down(); await page.mouse.move(500, 320, { steps: 5 }); await page.mouse.up()
    await expect.poll(async () => (await read()).objects[0]?.style).toMatchObject({ background: '#1971c2', fill: 'cross-hatch' })
    await chooseTool(page, 'Sticky note')
    await page.mouse.move(610, 220); await page.mouse.down(); await page.mouse.move(850, 400, { steps: 5 }); await page.mouse.up()
    const editor = page.getByRole('textbox', { name: 'Edit sticky note' })
    await editor.fill('Decision recorded')
    await editor.press('Control+Enter')
    await expect.poll(async () => (await read()).objects.find(item => item.kind === 'note')).toMatchObject({ text: 'Decision recorded', w: 240, h: 180, created_at: expect.any(Number) })
    await page.reload()
    await expect(page.getByText('Decision recorded')).toBeVisible()
    await page.locator('[data-kind="note"]').click()
    await page.getByRole('group', { name: 'Selection tools' }).getByRole('button', { name: 'Style' }).click()
    const properties = page.getByRole('region', { name: 'Selection inspector' })
    const font = properties.getByLabel('Custom font family')
    await font.fill('Georgia'); await font.press('Enter')
    await properties.getByRole('button', { name: 'Favorite font', exact: true }).click()
    await expect(properties.getByRole('button', { name: 'Georgia', exact: true })).toBeVisible()
    await expect.poll(async () => (await read()).objects.find(item => item.kind === 'note')?.style?.font_name).toBe('Georgia')
  })
})

test('uses the localized command registry and Excalidraw keymap', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(origin + '/boards/' + board.id)
    await command(page, 'Canvas preferences')
    const panel = page.getByRole('region', { name: 'Canvas preferences' })
    await panel.getByLabel('Keyboard layout').selectOption('excalidraw')
    await panel.getByLabel('Language', { exact: true }).selectOption('pt-BR')
    await expect(page.getByRole('navigation', { name: 'Ferramentas do canvas' })).toBeVisible()
    await page.getByRole('region', { name: 'Preferências do canvas' }).getByLabel('Idioma', { exact: true }).selectOption('ar')
    await expect(page.getByRole('navigation', { name: 'أدوات اللوحة' })).toBeVisible()
    await page.getByRole('navigation', { name: 'أدوات اللوحة' }).getByRole('button', { name: 'أدوات الرسم' }).click()
    await expect(page.locator('.canvas-command-popup[data-open]')).toHaveAttribute('dir', 'rtl')
    await page.keyboard.press('Escape')
    await page.getByRole('region', { name: 'تفضيلات اللوحة' }).getByLabel('اللغة', { exact: true }).selectOption('en')
    await page.getByRole('region', { name: 'Canvas preferences' }).getByRole('button', { name: /Close/ }).click()
    await page.getByRole('main', { name: 'Canvas workspace' }).focus()
    await page.keyboard.press('0')
    await expect(page.getByRole('main', { name: 'Canvas workspace' })).toHaveAttribute('data-tool', 'eraser')
  })
})

test('crops an image without changing its stored bytes', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    await page.goto(origin + '/boards/' + initial.id)
    const png = await page.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = 400; canvas.height = 300; const context = canvas.getContext('2d')!; context.fillStyle = '#dd9966'; context.fillRect(0, 0, 400, 300); return canvas.toDataURL('image/png').split(',')[1]! })
    const image = Buffer.from(png, 'base64')
    const uploaded = await request.post(api + '/images', { data: image, headers: { 'content-type': 'image/png' } })
    expect(uploaded.ok()).toBe(true)
    const digest = (await uploaded.json()).image
    expect((await request.post(api, { data: { version: initial.version, put: [{ id: 'image', kind: 'image', image: digest, x: 0, y: 0, w: 400, h: 300 }] } })).ok()).toBe(true)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(origin + '/boards/' + initial.id)
    await page.locator('[data-object="image"]').click()
    await command(page, 'Crop image')
    const crop = page.getByRole('dialog', { name: 'Crop image' })
    await expect(crop.locator('.canvas-crop-surface img')).toBeVisible()
    await expect.poll(() => crop.locator('.canvas-crop-surface img').evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(400)
    const handle = crop.locator('[data-crop-handle="se"]')
    const box = (await handle.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x - 90, box.y - 90, { steps: 5 }); await page.mouse.up()
    await crop.getByRole('button', { name: 'Apply crop' }).click()
    await expect.poll(async () => ((await (await request.get(api)).json()) as Board).objects[0]?.crop?.w).toBeLessThan(1)
    const saved = (await (await request.get(api)).json()) as Board
    expect(saved.objects[0]?.image).toBe(digest)
    const bytes = await (await request.get(api + '/images/' + digest)).body()
    expect(bytes).toEqual(image)
  })
})

test('keeps web providers offline until the embed is activated by the user', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    let requests = 0
    await page.route('https://www.youtube-nocookie.com/**', route => { requests++; return route.fulfill({ contentType: 'text/html', body: '<!doctype html><h1>Provider video</h1>' }) })
    await page.goto(origin + '/boards/' + initial.id)
    await command(page, 'Web embed')
    const embed = page.getByRole('dialog', { name: 'Web embed' })
    await embed.getByLabel('Web address').fill('https://youtu.be/dQw4w9WgXcQ')
    await embed.getByRole('button', { name: 'Insert embed' }).click()
    const card = page.locator('[data-kind="embed"]')
    await expect(card).toBeVisible()
    expect(requests).toBe(0)
    await card.getByRole('button', { name: 'Activate embed' }).click()
    const broker = card.frameLocator('iframe')
    await expect(broker.getByRole('link', { name: 'Load www.youtube-nocookie.com' })).toBeVisible()
    expect(requests).toBe(0)
    await broker.getByRole('link', { name: 'Load www.youtube-nocookie.com' }).click()
    await expect.poll(() => requests).toBe(1)
    await expect(broker.frameLocator('iframe').getByText('Provider video')).toBeVisible()
  })
})

test('queues explicit diagram and wireframe requests and opens the returned HTML', async ({ page, request, context }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    await page.goto(origin + '/boards/' + initial.id)
    await command(page, 'Generate diagram with agent')
    const comment = page.getByRole('textbox', { name: 'Comment', exact: true })
    await expect(comment).toHaveValue(/Create an editable diagram/)
    await comment.fill('Create an editable sign-in flow diagram.')
    const send = page.getByRole('button', { name: 'Post and send' })
    expect((await (await request.get(api + '/requests')).json()).requests).toHaveLength(0)
    await send.click()
    await expect(page.locator('.agent-notice, .agent-thread-notice').filter({ hasText: 'Waiting for agent' })).toBeVisible()
    const { requests: [diagramRequest] } = await (await request.get(api + '/requests')).json()
    expect(diagramRequest).toMatchObject({ region: expect.any(Object) })
    const progress = (id: string, value: string) => request.post(api + '/requests/' + id + '/progress', { data: JSON.stringify(value), headers: { 'Content-Type': 'application/json' } })
    expect((await progress(diagramRequest.id, 'working')).ok()).toBe(true)
    const drawing = [{ id: 'signin', kind: 'rect', text: 'Sign in', x: 100, y: 100, w: 200, h: 100 }, { id: 'continue', kind: 'rect', text: 'Continue', x: 440, y: 100, w: 200, h: 100 }]
    const current = await (await request.get(api)).json() as Board
    expect((await request.post(api, { data: { version: current.version, put: drawing } })).ok()).toBe(true)
    expect((await progress(diagramRequest.id, 'completed')).ok()).toBe(true)
    await page.getByRole('button', { name: 'Close thread', exact: true }).click()
    await expect(page.locator('[data-object="signin"]')).toBeVisible()
    await page.locator('[data-object="signin"]').click()
    await command(page, 'Turn wireframe into HTML')
    await expect(comment).toHaveValue(/Create an interactive HTML artifact/)
    await comment.fill('Create an interactive sign-in button.')
    await send.click()
    await expect(page.locator('.agent-notice, .agent-thread-notice').filter({ hasText: 'Waiting for agent' })).toBeVisible()
    const readWireframe = async () => ((await (await request.get(api + '/requests')).json()).requests as { id: string, selection?: string[] }[]).find(item => item.id !== diagramRequest.id)
    await expect.poll(readWireframe).toMatchObject({ selection: ['signin'] })
    const wireframeRequest = (await readWireframe())!
    expect(wireframeRequest).toMatchObject({ selection: ['signin'] })
    const html = '<!doctype html><button onclick="this.textContent=\'Signed in\'">Sign in</button>'
    const published = await request.post(origin + '/api/publish', { data: { title: 'Generated sign-in', html } })
    expect(published.ok()).toBe(true)
    const { review_id: review } = await published.json()
    const before = await (await request.get(api)).json() as Board
    expect((await request.post(api, { data: { version: before.version, put: [{ id: 'generated', kind: 'artifact', review, x: 100, y: 330, w: 360, h: 180 }] } })).ok()).toBe(true)
    expect((await progress(wireframeRequest.id, 'completed')).ok()).toBe(true)
    await page.getByRole('button', { name: 'Close thread', exact: true }).click()
    const artifact = page.locator('[data-object="generated"]')
    await expect(artifact).toBeVisible()
    await artifact.locator('.canvas-artifact-clip').click()
    await command(page, 'Copy HTML source')
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(html)
    await artifact.getByRole('button', { name: 'Interact with preview' }).click()
    await artifact.frameLocator('iframe').getByRole('button', { name: 'Sign in' }).click()
    await expect(artifact.frameLocator('iframe').getByRole('button', { name: 'Signed in' })).toBeVisible()
  })
})

test('clears drawings with confirmation and preserves previews and locked objects', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    const published = await request.post(origin + '/api/publish', { data: { title: 'Preview', html: '<!doctype html><p>Keep this preview</p>' } })
    const { review_id: review } = await published.json()
    const put = [{ id: 'frame', kind: 'frame', x: 0, y: 0, w: 600, h: 400 },
      { id: 'preview', kind: 'artifact', review, frame: 'frame', x: 10, y: 20, w: 360, h: 180 },
      { id: 'locked', kind: 'rect', locked: true, x: 650, y: 0, w: 100, h: 80 },
      { id: 'drawing', kind: 'ellipse', x: 700, y: 250, w: 100, h: 100 }]
    const read = async () => (await (await request.get(api)).json() as Board).objects.map(item => item.id)
    expect((await request.post(api, { data: { version: initial.version, put } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    await command(page, 'Clear drawing')
    const dialog = page.getByRole('dialog', { name: 'Clear drawing?' })
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    expect(await read()).toHaveLength(4)
    await command(page, 'Clear drawing')
    await dialog.getByRole('button', { name: 'Clear drawing' }).click()
    await expect.poll(read).toEqual(['frame', 'preview', 'locked'])
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(read).toContain('drawing')
  })
})

test('uses the authored text direction for multilingual editing and display', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    await page.goto(origin + '/boards/' + initial.id)
    await chooseTool(page, 'Text')
    await page.mouse.click(440, 300)
    const editor = page.getByRole('textbox', { name: 'Edit text' })
    await editor.fill('مرحبا بالعالم — שלום')
    await expect(editor).toHaveCSS('direction', 'rtl')
    await editor.press('Control+Enter')
    await expect.poll(async () => ((await (await request.get(api)).json()) as Board).objects[0]?.text).toBe('مرحبا بالعالم — שלום')
    await page.reload()
    await expect(page.locator('.canvas-text-content')).toHaveCSS('direction', 'rtl')
    await page.locator('[data-kind="text"]').dblclick()
    await editor.fill('日本語 中文 한글')
    await expect(editor).toHaveCSS('direction', 'ltr')
    await editor.press('Control+Enter')
    await expect.poll(async () => ((await (await request.get(api)).json()) as Board).objects[0]?.text).toBe('日本語 中文 한글')
  })
})


test('cycles new arrow routing with repeated A presses', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    await page.goto(origin + '/boards/' + initial.id)
    await page.getByRole('main', { name: 'Canvas workspace' }).focus()
    await page.keyboard.press('a')
    await page.keyboard.press('a')
    await expect(page.getByText('Arrow route: curved.')).toBeVisible()
    await page.keyboard.press('a')
    await expect(page.getByText('Arrow route: orthogonal.')).toBeVisible()
    await page.mouse.move(300, 200); await page.mouse.down(); await page.mouse.move(560, 350, { steps: 4 }); await page.mouse.up()
    await expect.poll(async () => ((await (await request.get(api)).json()) as Board).objects[0]?.style?.route).toBe('elbow')
  })
})


test('binds existing text, separates it again and keeps the shape', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    const items = [{ id: 'shape', kind: 'rect', x: 100, y: 100, w: 200, h: 140 },
      { id: 'label', kind: 'text', x: 450, y: 100, w: 150, h: 60, text: 'Decision', font_size: 24 }]
    expect((await request.post(api, { data: { version: initial.version, put: items } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    await page.locator('g[data-object="shape"]').click()
    await page.locator('article[data-object="label"]').click({ modifiers: ['Shift'] })
    await command(page, 'Bind text to shape')
    const read = async () => ((await (await request.get(api)).json()) as Board).objects
    await expect.poll(read).toMatchObject([{ id: 'shape', kind: 'rect', text: 'Decision', font_size: 24 }])
    await command(page, 'Unbind text from shape')
    await expect.poll(async () => (await read()).length).toBe(2)
    expect((await read()).find(item => item.id === 'shape')?.text).toBeUndefined()
    expect((await read()).find(item => item.kind === 'text')?.text).toBe('Decision')
    await command(page, 'Lock all objects')
    await expect.poll(async () => (await read()).every(item => item.locked)).toBe(true)
    await command(page, 'Unlock all objects')
    await expect.poll(async () => (await read()).every(item => !item.locked)).toBe(true)
    await page.reload()
    await expect(page.getByText('Decision')).toBeVisible()
  })
})

test('edits ellipse wedge start and sweep in percent and degrees', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    expect((await request.post(api, { data: { version: initial.version, put: [{ id: 'shape', kind: 'ellipse', x: 100, y: 100, w: 260, h: 220 }] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    await page.locator('g[data-object="shape"]').click()
    await command(page, 'Arrange')
    const panel = page.getByRole('region', { name: 'Selection inspector' })
    await panel.getByRole('button', { name: 'Convert to pie slice' }).click()
    const sweep = panel.getByLabel('Sweep (%)', { exact: true })
    await expect(sweep).toHaveValue('35')
    await sweep.fill('25'); await sweep.press('Enter')
    const start = panel.getByLabel('Start angle (%)', { exact: true })
    await start.fill('75'); await start.press('Enter')
    const read = async () => ((await (await request.get(api)).json()) as Board).objects[0]!.pie
    await expect.poll(async () => (await read())?.start).toBeCloseTo(Math.PI * 1.5)
    await expect.poll(async () => (await read())!.end - (await read())!.start).toBeCloseTo(Math.PI / 2)
    await panel.getByLabel('Pie angle units').selectOption('degrees')
    await expect(panel.getByLabel('Sweep (°)', { exact: true })).toHaveValue('90')
    await panel.getByRole('button', { name: 'Restore full ellipse' }).click()
    await expect.poll(read).toBeUndefined()
  })
})


test('opens and closes an existing polygon without discarding its points', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    const points = [[0, 0], [200, 0], [120, 140]]
    expect((await request.post(api, { data: { version: initial.version, put: [{ id: 'polygon', kind: 'line', x: 100, y: 100, w: 200, h: 140, points, closed: true }] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + initial.id)
    const path = page.locator('g[data-object="polygon"]')
    await path.click()
    const read = async () => ((await (await request.get(api)).json()) as Board).objects[0]!
    await command(page, 'Open polygon')
    await expect.poll(async () => (await read()).closed).toBeUndefined()
    await command(page, 'Close polygon')
    await expect.poll(async () => (await read()).closed).toBe(true)
    expect((await read()).points).toEqual(points)
    await command(page, 'Open polygon')
    await expect.poll(async () => (await read()).closed).toBeUndefined()
    await chooseTool(page, 'Bucket fill')
    await page.mouse.click(600, 360)
    await expect(page.getByText('Choose an unlocked, enclosed region with a simpler outline.')).toBeVisible()
  })
})

import { expect, test } from '@playwright/test'
import { withBoard } from './canvas-fixture'

test('follows an agent selection without camera and sends a single explicit request', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const agent = '1a50cf03-b929-4fff-bda9-657a500f7377'
    const note = { id: 'memo', kind: 'note', text: 'Check cutover', w: 200, h: 120, x: 0, y: 0 }
    const response = await request.post(api, { data: { version: board.version, put: [note] } })
    expect(response.ok()).toBeTruthy()
    await page.goto(origin + '/boards/' + board.id)
    await page.getByText('Check cutover').click()
    const presence = await request.post(api + '/presence', { data: {
      session: agent, agent: true, name: 'Codex', selection: ['memo'], activity: 'Checking the button', busy: true,
    } })
    expect(presence.ok()).toBeTruthy()
    const avatar = page.getByRole('button', { name: 'Follow Codex' })
    await expect(avatar).toContainText('Checking the button')
    await expect(avatar.locator('.agent-busy')).toBeVisible()
    await avatar.click()
    await expect(page.getByText('Following Codex')).toBeVisible()
    await page.getByRole('button', { name: 'Send to agent' }).click()
    const dialog = page.getByRole('dialog', { name: 'Send to agent' })
    await dialog.getByLabel('Recipient').selectOption(agent)
    await dialog.getByRole('textbox').fill('Use the shorter label')
    await dialog.getByRole('button', { name: 'Send request' }).click()
    await expect(dialog.getByRole('status')).toHaveText('Request queued')
    await dialog.getByRole('button', { name: 'Done' }).click()
    const { requests } = await (await request.get(api + '/requests')).json()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ selection: ['memo'], agent_session: agent })
    const detail = await (await request.get(api + '/requests/' + requests[0].id)).json()
    expect(detail.message).toBe('Use the shorter label')
    expect(detail.objects[0].text).toBe('Check cutover')
    await request.post(api + '/presence', { data: { session: agent, agent: true, activity: 'Done', busy: false } })
    await expect(avatar).toContainText('Done')
    await expect(avatar.locator('.agent-busy')).toHaveCount(0)
    await page.getByRole('button', { name: 'Send to agent' }).click()
    await dialog.getByText('Select area').click()
    await page.mouse.move(125, 140)
    await page.mouse.down()
    await page.mouse.move(805, 600)
    await page.mouse.up()
    await expect(dialog.getByText('Selected area')).toBeVisible()
    await dialog.getByRole('button', { name: 'Send request' }).click()
    await expect(dialog.getByRole('status')).toHaveText('Request queued')
    const next = await (await request.get(api + '/requests')).json()
    expect(next.requests).toHaveLength(2)
    expect(next.requests.some((item: { region?: { w: number } }) => item.region?.w === 680)).toBe(true)
  })
})

test('drops a bitmap, reloads, duplicates and pastes without embedding binary data in board snapshots', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    await page.goto(origin + '/boards/' + board.id)
    await expect(page.getByText('Empty canvas')).toBeVisible()
    async function insert(type: 'drop' | 'paste') {
      await page.evaluate(async event => {
        const canvas = document.createElement('canvas')
        canvas.width = 220
        canvas.height = 150
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = '#00aa55'
        ctx.fillRect(0, 0, 220, 150)
        const png = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)))
        const dt = new DataTransfer()
        dt.items.add(new File([png], 'test.png', { type: 'image/png' }))
        document.querySelector('main')!.dispatchEvent(event === 'drop'
          ? new DragEvent('drop', { dataTransfer: dt, clientX: 500, clientY: 300, bubbles: true })
          : new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }))
      }, type)
    }
    await insert('drop')
    const images = page.getByRole('img', { name: 'Canvas image' })
    await expect(images).toHaveCount(1)
    const snapshot = async () => (await (await request.get(api)).json()).objects
    await expect.poll(snapshot).toHaveLength(1)
    const [image] = await snapshot()
    expect(image.image).toMatch(/^[a-f0-9]{64}$/)
    expect(image).toMatchObject({ kind: 'image', w: 220, h: 150 })
    await page.reload()
    await expect.poll(() => images.first().evaluate((node: HTMLCanvasElement) => node.getContext('2d')!.getImageData(0, 0, 1, 1).data[1])).toBe(170)
    await images.click()
    await page.keyboard.press('Control+d')
    await expect.poll(snapshot).toHaveLength(2)
    await insert('paste')
    await expect.poll(snapshot).toHaveLength(3)
    expect(new Set((await snapshot()).map((object: { image: string }) => object.image)).size).toBe(1)
    expect((await request.post(api + '/images', { headers: { 'Content-Type': 'image/png' }, data: Buffer.from('not png') })).status()).toBe(400)
  })
})

test('keeps the original image of a submitted frame after the frame is deleted', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const png = await page.screenshot()
    const uploaded = await request.post(api + '/images', { data: png, headers: { 'Content-Type': 'image/png' } })
    const { image } = await uploaded.json()
    const frame = { id: 'checkout', kind: 'frame', text: 'Checkout', x: 0, y: 0, w: 500, h: 500 }
    const icon = { id: 'button', kind: 'image', image, frame: frame.id, x: 20, y: 30, w: 50, h: 50 }
    const saved = await request.post(api, { data: { version: board.version, put: [frame, icon] } })
    expect(saved.ok()).toBeTruthy()
    const { version } = await saved.json()
    const sent = await request.post(api + '/requests', { data: {
      version, selection: [frame.id], attempt: 'e505f0e8-f9d9-47af-9d41-ed9e1f63b39a',
    } })
    expect(sent.status()).toBe(202)
    const receipt = await sent.json()
    expect((await request.post(api, { data: { version, remove: [frame.id, icon.id] } })).ok()).toBeTruthy()
    expect((await request.get(api + '/images/' + image)).status()).toBe(404)
    const frozen = api + '/requests/' + receipt.id + '/images/'
    expect(await (await request.get(frozen + image)).body()).toEqual(png)
    expect((await request.get(frozen + '0'.repeat(64))).status()).toBe(404)
  })
})

test('supports constrained shapes, styles, keyboard nudge and alignment', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const snapshot = async () => (await (await request.get(api)).json()).objects
    await page.goto(origin + '/boards/' + board.id)
    const tool = (name: string) => page.getByRole('button', { name, exact: true })
    await tool('Diamond').click()
    await page.keyboard.down('Shift')
    await page.mouse.move(250, 240)
    await page.mouse.down()
    await page.mouse.move(390, 315, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await tool('Fill shape').click()
    await tool('Dashed stroke').click()
    await page.getByLabel('Stroke width').selectOption('5')
    await expect.poll(snapshot).toMatchObject([{ kind: 'diamond', w: 140, h: 140, filled: true, dashed: true, stroke: 5 }])
    const [initial] = await snapshot()
    await tool('Select').click()
    await page.keyboard.press('Shift+ArrowRight')
    await expect.poll(async () => (await snapshot())[0].x).toBe(initial.x + 10)
    await page.keyboard.press('Control+d')
    await expect.poll(snapshot).toHaveLength(2)
    await page.keyboard.press('Control+a')
    await tool('Align left').click()
    await expect.poll(async () => new Set((await snapshot()).map((i: { x: number }) => i.x)).size).toBe(1)
    await page.reload()
    await expect(page.locator('polygon[stroke-width="5"][stroke-dasharray]')).toHaveCount(2)
  })
})

test('keeps an uploaded image selectable above an overlapping HTML preview', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const published = await request.post(origin + '/api/publish', { data: {
      title: 'Backdrop', html: '<!doctype html><p>Background</p>',
    } })
    const { review_id: review } = await published.json()
    const card = { id: 'background', kind: 'artifact', x: 0, y: 0, w: 700, h: 500, review }
    expect((await request.post(api, { data: { version: board.version, put: [card] } })).ok()).toBeTruthy()
    await page.goto(origin + '/boards/' + board.id)
    const preview = page.locator('[data-object="background"]')
    await expect(preview).toBeVisible()
    const buffer = await page.screenshot({ clip: { x: 0, y: 0, width: 96, height: 48 } })
    await page.route(api, async route => {
      if (route.request().method() === 'POST') await new Promise(resolve => setTimeout(resolve, 1000))
      await route.continue()
    })
    await page.getByLabel('Choose images').setInputFiles({ name: 'overlay.png', mimeType: 'image/png', buffer })
    await expect.poll(async () => (await (await request.get(api)).json()).objects).toHaveLength(2)
    const image = page.getByRole('img', { name: 'Canvas image' })
    await expect(image).toHaveJSProperty('width', 96)
    const bounds = (await image.boundingBox())!
    await expect(preview.evaluate((node, point) => {
      const rect = node.getBoundingClientRect()
      return rect.left <= point.x && point.x <= rect.right && rect.top <= point.y && point.y <= rect.bottom
    }, bounds)).resolves.toBe(true)
    await image.click()
    await expect(page.locator('[data-kind="image"]')).toHaveAttribute('data-selected', 'true')
  })
})

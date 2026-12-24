import { expect, test } from '@playwright/test'
import { chooseThreads, chooseTool, withBoard } from './canvas-fixture'

test('follows an agent selection and sends shared selection and area comments', async ({ page, request }) => {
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
    const action = page.getByRole('group', { name: 'Selection tools' }).getByRole('button', { name: 'Comment on selection' })
    await action.click()
    const comment = page.getByRole('complementary', { name: 'Canvas comment' })
    const message = comment.getByRole('textbox', { name: 'Comment', exact: true })
    await expect(message).toBeFocused()
    await expect(page.locator('dialog:modal')).toHaveCount(0)
    const sendToAgent = comment.getByRole('checkbox', { name: 'Send to agent', exact: true })
    await expect(sendToAgent).not.toBeChecked()
    await message.fill('Use the shorter label')
    await message.press('Escape')
    await expect(action).toBeFocused()
    await action.click()
    await expect(message).toHaveValue('Use the shorter label')
    await sendToAgent.check()
    await expect(comment.getByText('Any available agent on this canvas can pick it up.')).toBeVisible()
    const choose = comment.getByRole('button', { name: 'Choose agent' })
    await expect(choose).toHaveAttribute('aria-expanded', 'false')
    await choose.click()
    const choices = comment.getByRole('group', { name: 'Agent choices' })
    await expect(choices.getByRole('button', { name: /Any available agent/ })).toHaveAttribute('aria-pressed', 'true')
    await choices.getByRole('button', { name: /Codex · 1a50cf/ }).click()
    await expect(comment.getByText('Only Codex · 1a50cf · Not listening')).toBeVisible()
    await sendToAgent.uncheck()
    await sendToAgent.check()
    await expect(choose).toHaveAttribute('aria-expanded', 'false')
    await expect(comment.getByText('Any available agent on this canvas can pick it up.')).toBeVisible()
    await choose.click()
    await choices.getByRole('button', { name: /Codex · 1a50cf/ }).click()
    await comment.getByRole('button', { name: 'Post and send', exact: true }).click()
    const thread = page.getByRole('complementary', { name: 'Canvas thread #1' })
    await expect(thread.getByRole('article', { name: 'Conversation' })).toContainText('Use the shorter label')
    await expect(page.locator('.agent-notice, .agent-thread-notice').filter({ hasText: 'Waiting for agent' })).toBeVisible()
    const { requests } = await (await request.get(api + '/requests')).json()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ selection: ['memo'], agent_session: agent })
    const detail = await (await request.get(api + '/requests/' + requests[0].id)).json()
    expect(detail.objects).toContainEqual(expect.objectContaining({ id: 'memo', text: 'Check cutover' }))
    const { objects } = await (await request.get(api)).json()
    expect(objects).toContainEqual(expect.objectContaining({
      id: requests[0].canvas_thread, anchor: 'memo',
      messages: [expect.objectContaining({ text: 'Use the shorter label' })],
    }))
    await request.post(api + '/presence', { data: { session: agent, agent: true, activity: 'Done', busy: false } })
    const agentAvatar = page.getByRole('button', { name: /^(Follow|Stop following) Codex$/ })
    await expect(agentAvatar).toContainText('Done')
    await expect(agentAvatar.locator('.agent-busy')).toHaveCount(0)
    await thread.getByRole('button', { name: 'Close thread' }).click()
    await page.getByRole('button', { name: 'Comment area' }).click()
    await expect(comment).toBeHidden()
    await page.mouse.move(125, 140)
    await page.mouse.down()
    await page.mouse.move(805, 600)
    await page.mouse.up()
    await expect(message).toBeFocused()
    await message.fill('Keep this area clear')
    await sendToAgent.check()
    const other = '1b50cf03-b929-4fff-bda9-657a500f7377'
    expect((await request.post(api + '/presence', { data: { session: other, agent: true, name: 'Claude' } })).ok()).toBe(true)
    await expect(page.getByRole('button', { name: 'Follow Claude' })).toBeVisible()
    await choose.click()
    await choices.getByRole('button', { name: /Claude · 1b50cf/ }).click()
    expect((await request.post(api + '/presence', { data: { session: other, leave: true } })).ok()).toBe(true)
    await expect(comment.getByRole('alert')).toHaveText('Session ended. Choose another agent or use the default.')
    await expect(message).toHaveValue('Keep this area clear')
    await expect(comment.getByRole('button', { name: 'Post and send', exact: true })).toBeDisabled()
    await comment.getByRole('button', { name: 'Change agent' }).click()
    await choices.getByRole('button', { name: /Any available agent/ }).click()
    await expect(comment.getByText('Any available agent on this canvas can pick it up.')).toBeVisible()
    const defaultRequest = page.waitForRequest(operation => operation.method() === 'POST' && operation.url() === api + '/requests')
    await comment.getByRole('button', { name: 'Post and send', exact: true }).click()
    expect((await defaultRequest).postDataJSON()).not.toHaveProperty('agent_session')
    await expect(comment).toBeHidden()
    const next = await (await request.get(api + '/requests')).json()
    expect(next.requests).toHaveLength(2)
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
    await inbox.getByRole('button', { name: 'Filter by agent' }).click()
    await expect(inbox.getByRole('button', { name: /Keep this area clear/ })).toBeVisible()
    const first = inbox.getByRole('button', { name: /Use the shorter label/ })
    await expect(first).toContainText('Waiting for agent')
    const progress = api + '/requests/' + requests[0].id + '/progress'
    expect((await request.post(progress, { data: JSON.stringify('working'), headers: { 'Content-Type': 'application/json' } })).ok()).toBe(true)
    await expect(first).toContainText('Agent working', { timeout: 8000 })
    expect((await request.post(progress, { data: JSON.stringify('completed'), headers: { 'Content-Type': 'application/json' } })).ok()).toBe(true)
    await expect(first).toContainText('Request completed', { timeout: 8000 })
    await first.click()
    const receipt = thread.locator('summary').filter({ hasText: 'Request completed' })
    await expect(receipt).not.toContainText('Codex')
    await expect(receipt).toHaveCSS('min-height', '44px')
    await expect(receipt.locator('svg.lucide-play')).toHaveCount(0)
    await receipt.click()
    await expect(thread.getByRole('list', { name: 'Agent requests' })).toContainText('Codex · ' + agent.slice(0, 6))
    await expect(thread.getByRole('button', { name: 'Copy request reference' })).toBeVisible()
    expect(next.requests).toContainEqual(expect.objectContaining({
      canvas_thread: expect.any(String), region: expect.objectContaining({ w: 680 }),
    }))
    const areaRequest = next.requests.find((item: { id: string }) => item.id !== requests[0].id)
    expect((await request.post(api + '/requests/' + areaRequest.id + '/ack')).ok()).toBe(true)
    await thread.getByRole('button', { name: 'Back to canvas inbox' }).click()
    const areaRow = inbox.getByRole('button', { name: /Keep this area clear/ })
    await expect(areaRow).toContainText('Agent received request', { timeout: 8000 })
    await expect(areaRow).not.toContainText('Any available agent')
    await areaRow.click()
    const history = page.locator('.agent-thread-status')
    await expect(history.locator('summary')).toHaveText('Agent received request')
    await history.locator('summary').click()
    await expect(history.getByRole('list', { name: 'Agent requests' })).toContainText('Any available agent')
  })
})

test('keeps a frame request valid across unrelated edits and requires review of a changed preview', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    async function publish(title: string, text: string, review?: string) {
      const response = await request.post(origin + '/api/publish', { data: {
        review, title, html: '<!doctype html><p>' + text + '</p>',
      } })
      expect(response.ok()).toBe(true)
      return await response.json() as { review_id: string, revision: string }
    }
    const first = await publish('Target', 'Revision A')
    const second = await publish('Other', 'Other initial')
    const target = { id: 'target', kind: 'frame', text: 'Target frame', x: 0, y: 0, w: 360, h: 280 }
    const other = { id: 'other', kind: 'frame', text: 'Other frame', x: 540, y: 0, w: 360, h: 280 }
    const seed = await request.post(api, { data: { version: board.version, put: [
      target, other,
      { id: 'target-preview', kind: 'artifact', frame: target.id, review: first.review_id, x: 30, y: 65, w: 260, h: 150 },
      { id: 'other-preview', kind: 'artifact', frame: other.id, review: second.review_id, x: 30, y: 65, w: 260, h: 150 },
    ] } })
    expect(seed.ok()).toBe(true)
    const { version } = await seed.json()
    await page.setViewportSize({ width: 1280, height: 780 })
    await page.goto(origin + '/boards/' + board.id)
    const targetPreview = page.frameLocator('[data-object="target-preview"] iframe')
    await expect(targetPreview.getByText('Revision A')).toBeVisible()
    await page.getByRole('button', { name: 'Rename frame Target frame' }).click()
    const open = page.getByRole('group', { name: 'Selection tools' }).getByRole('button', { name: 'Comment on selection' })
    const composer = page.getByRole('complementary', { name: 'Canvas comment' })
    const message = composer.getByRole('textbox', { name: 'Comment', exact: true })
    const sendToAgent = composer.getByRole('checkbox', { name: 'Send to agent', exact: true })
    const send = composer.getByRole('button', { name: 'Post and send', exact: true })
    await open.click()
    await message.fill('Review this frame')
    await sendToAgent.check()
    await expect(send).toBeEnabled()
    await publish('Other', 'Other updated', second.review_id)
    const edited = await request.post(api, { data: { version, put: [{ ...other, text: 'Renamed elsewhere' }] } })
    expect(edited.ok()).toBe(true)
    await expect(page.getByRole('button', { name: 'Rename frame Renamed elsewhere' })).toBeVisible()
    await send.click()
    await expect(composer).toBeHidden()
    await page.getByRole('complementary', { name: 'Canvas thread #1' })
      .getByRole('button', { name: 'Close thread' }).click()

    const snapshot = origin + '/api/reviews/' + first.review_id
    const snapshotA: unknown = await (await request.get(snapshot)).json()
    await page.route(snapshot, route => route.fulfill({ json: snapshotA }))
    const next = await publish('Target', 'Revision B', first.review_id)
    await page.getByRole('button', { name: 'Rename frame Target frame' }).click()
    await open.click()
    await message.fill('Keep my draft')
    await sendToAgent.check()
    const confirm = composer.getByRole('button', { name: 'Use current canvas' })
    await expect(confirm).toBeVisible()
    await expect(send).toBeDisabled()
    await expect(targetPreview.getByText('Revision A')).toBeVisible()
    const list = async () => (await (await request.get(api + '/requests')).json()).requests
    const [accepted] = await list()
    expect(await list()).toHaveLength(1)
    const detail = async (id: string) => (await (await request.get(api + '/requests/' + id)).json())
    expect((await detail(accepted.id)).objects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: target.id }), expect.objectContaining({ id: 'target-preview', revision: first.revision }),
    ]))

    await page.unroute(snapshot)
    await expect(targetPreview.getByText('Revision B')).toBeVisible()
    await expect(send).toBeDisabled()
    await expect(message).toHaveValue('Keep my draft')
    await confirm.click()
    await send.click()
    await expect(composer).toBeHidden()
    const completed = (await list()).find((item: { id: string }) => item.id !== accepted.id)
    const saved = await detail(completed.id)
    expect(saved.objects).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: target.id }), expect.objectContaining({ id: 'target-preview', revision: next.revision }),
    ]))
    const { objects } = await (await request.get(api)).json()
    expect(objects).toContainEqual(expect.objectContaining({
      id: completed.canvas_thread, messages: [expect.objectContaining({ text: 'Keep my draft' })],
    }))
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
    await chooseTool(page, 'Diamond')
    await page.keyboard.down('Shift')
    await page.mouse.move(250, 240)
    await page.mouse.down()
    await page.mouse.move(390, 315, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    await tool('Select').click()
    await tool('Style').click()
    await tool('Fill shape').click()
    await tool('Dashed stroke').click()
    await page.getByLabel('Stroke width').selectOption('5')
    await expect.poll(snapshot).toMatchObject([{ kind: 'diamond', w: 140, h: 140, filled: true, dashed: true, stroke: 5 }])
    const [initial] = await snapshot()
    await tool('Select').click()
    await page.getByRole('main', { name: 'Canvas workspace' }).focus()
    await page.keyboard.press('Shift+ArrowRight')
    await expect.poll(async () => (await snapshot())[0].x).toBe(initial.x + 10)
    await page.keyboard.press('Control+d')
    await expect.poll(snapshot).toHaveLength(2)
    await page.keyboard.press('Control+a')
    await tool('Arrange').click()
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
    let releaseWrite!: () => void
    const heldWrite = new Promise<void>(resolve => { releaseWrite = resolve })
    await page.route(api, async route => {
      if (route.request().method() === 'POST') await heldWrite
      await route.continue()
    })
    const write = page.waitForRequest(req => req.url() === api && req.method() === 'POST')
    const image = page.getByRole('img', { name: 'Canvas image' })
    try {
      await page.getByLabel('Choose images').setInputFiles({ name: 'overlay.png', mimeType: 'image/png', buffer })
      await write
      await expect(image).toBeVisible()
    } finally { releaseWrite() }
    await expect.poll(async () => (await (await request.get(api)).json()).objects).toHaveLength(2)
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

test('keeps an inline draft after a lost response and retries the same request only once', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const note = { id: 'memo', kind: 'note', text: 'Keep this', w: 200, h: 120, x: 0, y: 0 }
    expect((await request.post(api, { data: { version: board.version, put: [note] } })).ok()).toBe(true)
    const attempts: string[] = []
    await page.route(api + '/requests', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      attempts.push(route.request().postDataJSON().attempt)
      if (attempts.length === 1) {
        const saved = await route.fetch()
        expect(saved.status()).toBe(202)
        const receipt = await saved.json()
        const failed = await request.post(api + '/requests/' + receipt.id + '/progress', {
          data: JSON.stringify('failed'), headers: { 'Content-Type': 'application/json' },
        })
        expect(failed.ok()).toBe(true)
        return route.abort('failed')
      }
      return route.continue()
    })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByText('Keep this').click()
    await page.getByRole('group', { name: 'Selection tools' }).getByRole('button', { name: 'Comment on selection' }).click()
    const field = page.getByRole('textbox', { name: 'Comment', exact: true })
    await field.fill('Check this')
    await field.press('Shift+Enter')
    await field.pressSequentially('before release')
    await expect(field).toHaveValue('Check this\nbefore release')
    expect(attempts).toHaveLength(0)
    await page.getByRole('checkbox', { name: 'Send to agent', exact: true }).check()
    await page.getByRole('button', { name: 'Post and send', exact: true }).click()
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(field).toHaveValue('Check this\nbefore release')
    await page.getByRole('button', { name: 'Retry request' }).click()
    await expect(field).toBeHidden()
    await expect(page.locator('.agent-notice, .agent-thread-notice').filter({ hasText: 'Request failed' })).toBeVisible()
    expect(attempts).toHaveLength(2)
    expect(attempts[0]).toBeTruthy()
    expect(attempts[1]).toBe(attempts[0])
    const result = await (await request.get(api + '/requests')).json()
    expect(result.requests).toHaveLength(1)
    expect(result.requests[0].selection).toEqual(['memo'])
    const { objects } = await (await request.get(api)).json()
    expect(objects.filter((item: { kind: string }) => item.kind === 'thread')).toMatchObject([{
      id: result.requests[0].canvas_thread, messages: [{ text: 'Check this\nbefore release' }],
    }])
  })
})

test('sends a board discussion on a phone without submitting the pending reply', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const thread = { id: 'feedback', kind: 'thread', x: 100, y: 100, w: 24, h: 24,
      messages: [{ name: 'Reviewer', text: 'Initial feedback' }] }
    expect((await request.post(api, { data: { version: board.version, put: [thread] } })).ok()).toBe(true)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Thread 1', exact: true }).click()
    const reply = page.getByRole('textbox', { name: 'Reply' })
    await reply.fill('Unsent reply')
    const discussion = page.getByRole('complementary', { name: /Canvas thread/ })
    const forward = discussion.getByRole('button', { name: 'Send conversation to agent' })
    await forward.press('Enter')
    await expect(discussion.getByText('Only posted messages are included. Your draft stays here.')).toBeVisible()
    await discussion.getByRole('button', { name: 'Cancel' }).click()
    await expect(forward).toBeFocused()
    await expect(reply).toHaveValue('Unsent reply')
    await forward.click()
    await expect(page.getByRole('textbox', { name: 'Request message' })).toHaveCount(0)
    const send = page.getByRole('button', { name: 'Send request' })
    await expect(send).toBeInViewport()
    await send.click()
    await expect(send).toBeHidden()
    await expect(reply).toHaveValue('Unsent reply')
    await expect(forward).toBeFocused()
    const result = await (await request.get(api + '/requests')).json()
    expect(result.requests).toHaveLength(1)
    expect(result.requests[0].selection).toEqual(['feedback'])
    const saved = await (await request.get(api + '/requests/' + result.requests[0].id)).json()
    expect(JSON.stringify(saved)).not.toContain('Unsent reply')
    expect(saved.objects[0].messages).toHaveLength(1)
  })
})

test('lets a keyboard user adjust an area and cancel without queuing feedback', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    await page.goto(origin + '/boards/' + board.id)
    const action = page.getByRole('button', { name: 'Comment area', exact: true })
    await expect(action).toHaveText('')
    await expect(action.locator('svg')).toBeVisible()
    await action.press('Enter')
    const picker = page.getByRole('group', { name: 'Select an area' })
    await expect(picker).toBeFocused()
    await picker.press('Enter')
    await picker.press('ArrowRight')
    await picker.press('Shift+ArrowDown')
    await picker.press('Enter')
    const field = page.getByRole('textbox', { name: 'Comment', exact: true })
    await expect(field).toBeFocused()
    await field.fill('Do not post this')
    await field.press('Escape')
    await expect(field).toBeHidden()
    await expect(action).toBeFocused()
    expect((await (await request.get(api + '/requests')).json()).requests).toEqual([])
    expect((await (await request.get(api)).json()).objects).toEqual([])
  })
})

test('keeps the lower selected area visible while composing on a phone', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 390, height: 820 })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Comment area', exact: true }).click()
    await page.mouse.move(80, 525)
    await page.mouse.down()
    await page.mouse.move(280, 610)
    await page.mouse.up()
    const composer = page.getByRole('complementary', { name: 'Canvas comment' })
    await expect(composer).toBeVisible()
    const rect = (await composer.boundingBox())!
    expect(rect.y + rect.height).toBeLessThan(525)
    await expect(composer.getByRole('button', { name: 'Post comment' })).toBeInViewport()
    expect(await composer.evaluate(panel => panel.scrollWidth - panel.clientWidth)).toBeLessThanOrEqual(1)
  })
})

test('switches canvas panels without covering the picker or losing an inbox search on a narrow screen', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 320, height: 568 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.goto(origin + '/boards/' + board.id)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await chooseThreads(page)
    const search = page.getByRole('searchbox', { name: 'Search threads' })
    await search.fill('Layout')
    await button('Add artifact').click()
    await expect(search).toBeHidden()
    const picker = page.getByRole('region', { name: 'Add an artifact' })
    await expect(picker.getByRole('searchbox')).toBeFocused()
    await button('Close artifact picker').click()
    await expect(picker).toBeHidden()
    const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
    await expect(inbox).toBeVisible()
    await inbox.getByRole('button', { name: 'Filter by agent' }).click()
    expect(await inbox.evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy()
    await expect(search).toBeVisible()
    await expect(search).toHaveValue('Layout')
  })
})

test('resumes board events after a private stream slot becomes available', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const events = api + '/events'
    await page.route(events, route => route.fulfill({ status: 429 }), { times: 1 })
    const statuses: number[] = []
    page.on('response', response => {
      if (response.url() === events) statuses.push(response.status())
    })
    await page.goto(origin + '/boards/' + board.id)
    await expect(page.getByText('Empty canvas')).toBeVisible()
    await expect.poll(() => statuses).toEqual([429])
    const note = { id: 'fallback', kind: 'note', text: 'While polling', x: 0, y: 0, w: 180, h: 120 }
    expect((await request.post(api, { data: { version: board.version, put: [note] } })).ok()).toBe(true)
    await expect(page.getByText(note.text)).toBeVisible()
    await expect.poll(() => statuses, { timeout: 15000 }).toEqual([429, 200])
    const current = await (await request.get(api)).json()
    const updated = { ...note, text: 'After reconnect' }
    expect((await request.post(api, { data: { version: current.version, put: [updated] } })).ok()).toBe(true)
    await expect(page.getByText(updated.text)).toBeVisible()
    expect(statuses).toEqual([429, 200])
  })
})

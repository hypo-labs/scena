import { expect, test } from '@playwright/test'
import { chooseTool, withBoard } from './canvas-fixture'

test('keeps a comment on its sticky and separates message removal from deleting a thread', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const note = { id: 'memo', kind: 'note', text: 'Margins', x: 0, y: 0, w: 180, h: 120 }
    const read = async () => (await request.get(api)).json()
    await request.post(api, { data: { version: board.version, put: [note] } })
    await page.goto(origin + '/boards/' + board.id)
    await page.locator('[data-kind="note"]').first().click()
    await page.getByRole('button', { name: 'Comment on selection' }).click()
    await expect(page.getByRole('checkbox', { name: 'Send to agent', exact: true })).not.toBeChecked()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Keep this note')
    await page.getByRole('button', { name: 'Post comment' }).click()
    const discussion = page.getByRole('complementary', { name: /Canvas thread/ })
    const del = discussion.getByRole('button', { name: 'Comment actions' })
    await expect(del).toBeVisible()
    const saved = await read()
    expect((await (await request.get(api + '/requests')).json()).requests).toEqual([])
    const thread = saved.objects.find((item: {kind: string}) => item.kind === 'thread')
    expect(thread.anchor).toBe('memo')
    const pin = page.getByRole('button', { name: 'Thread 1', exact: true })
    const initial = await pin.boundingBox()
    expect(initial).toBeTruthy()
    const forged = { ...thread, messages: [{ ...thread.messages[0], text: '', deleted: true }] }
    const response = await request.post(api, { headers: { 'X-Scena-Author': 'f40c8e4b-82ee-49e5-8881-31fdc93e884d' },
      data: { version: saved.version, put: [forged] } })
    expect(response.status()).toBe(403)
    const reply = { name: thread.messages[0].name, text: 'Same name, other person' }
    await request.post(api, { data: { version: saved.version, put: [{ ...note, x: 60 },
      { ...thread, messages: [...thread.messages, reply] }] } })
    await expect(discussion).toContainText(reply.text)
    await expect.poll(async () => (await pin.boundingBox())?.x).not.toBe(initial!.x)
    await expect(del).toHaveCount(1)
    await del.click()
    await page.getByRole('menuitem', { name: 'Delete message…' }).click()
    const remove = page.getByRole('complementary', { name: 'Delete message' })
    await expect(remove.getByRole('heading', { name: 'Delete message?' })).toBeFocused()
    await expect(remove).toContainText('Only this message will be removed. Replies and sent requests stay.')
    await remove.getByRole('button', { name: 'Cancel' }).click()
    await expect(del).toBeFocused()
    await expect(discussion).toContainText('Keep this note')
    await del.click()
    await page.getByRole('menuitem', { name: 'Delete message…' }).click()
    await remove.getByRole('button', { name: 'Delete message', exact: true }).click()
    await expect.poll(async () => (await read()).objects.find((o: {id: string}) => o.id === thread.id).messages[0].deleted).toBe(true)
    await expect(discussion).toContainText('Message deleted')
    await expect(discussion).toContainText(reply.text)
    const confirmation = page.getByRole('complementary', { name: 'Delete thread' })
    for (const action of ['Cancel', 'Delete thread']) {
      await discussion.getByRole('button', { name: 'Thread actions' }).click()
      await page.getByRole('menuitem', { name: 'Delete thread…' }).click()
      await expect(confirmation).toContainText('2 messages')
      await confirmation.getByRole('button', { name: action }).click()
    }
    await expect.poll(async () => (await read()).objects.length).toBe(1)
  })
})

test('keeps busy agents visible in a crowded header and exposes other participants on a phone', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    for (let n = 0; n < 6; n++) {
      await request.post(origin + '/api/boards/' + board.id + '/presence', { data: {
        session: 'p' + n, name: n === 5 ? 'A long agent name for a small screen' : 'Agent ' + n,
        agent: true, busy: n === 5, activity: 'Adjusting the checkout button and its focus ring',
      } })
    }
    await page.setViewportSize({ width: 360, height: 740 })
    await page.goto(origin + '/boards/' + board.id)
    const busy = page.getByRole('button', { name: /Follow A long agent/ })
    await expect(busy.locator('.agent-busy')).toBeInViewport()
    await expect(busy.locator('.agent-details')).toBeInViewport()
    for (const width of [320, 390, 851, 970, 1280, 390]) {
      await page.setViewportSize({ width, height: 740 })
      await expect.poll(() => page.locator('.canvas-header').evaluate(el => el.scrollWidth <= el.clientWidth)).toBeTruthy()
    }
    await page.getByRole('button', { name: /more participants/ }).click()
    await page.getByRole('menuitem', { name: 'Follow Agent 1' }).click()
    await expect(page.getByText(/Following Agent 1/)).toBeVisible()
  })
})

test('selects a new two-click connection for immediate editing', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const note = { kind: 'note', y: 100, w: 160, h: 100 }
    const api = origin + '/api/boards/' + board.id
    const seed = await request.post(api, { data: { version: board.version, put: [
      { ...note, id: 'left', text: 'Before', x: 100 }, { ...note, id: 'right', text: 'After', x: 650 },
    ] } })
    expect(seed.ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    await chooseTool(page, 'Connect objects')
    await page.locator('[data-object="left"]').first().click()
    await page.locator('[data-object="right"]').first().click()
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    const tools = page.getByRole('group', { name: 'Selection tools' })
    await expect(tools.getByRole('button', { name: 'Comment on selection' })).toBeVisible()
    await tools.getByRole('button', { name: 'More selection actions' }).click()
    await expect(page.getByRole('button', { name: 'Delete selection' })).toBeEnabled()
    await expect.poll(async () => (await (await request.get(api)).json()).objects)
      .toContainEqual(expect.objectContaining({ kind: 'connection', from: 'left', to: 'right' }))
  })
})

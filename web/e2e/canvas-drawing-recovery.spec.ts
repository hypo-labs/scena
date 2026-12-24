import { expect, test } from '@playwright/test'
import { chooseTool, withBoard } from './canvas-fixture'

test('warns before reloading a dirty text editor and clears the warning after editing', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const note = { id: 'note', kind: 'note', x: 50, y: 50, w: 250, h: 160, text: 'Saved text' }
    expect((await request.post(api, { data: { version: board.version, put: [note] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const card = page.locator('[data-object="note"]')
    const editor = page.getByRole('textbox', { name: 'Edit sticky note' })
    const warns = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))

    await card.dblclick()
    await expect(editor).toBeFocused()
    expect(await warns()).toBe(false)
    await editor.fill('Changed text')
    expect(await warns()).toBe(true)
    await editor.fill(note.text)
    expect(await warns()).toBe(false)
    await editor.fill('Canceled text')
    await editor.press('Shift+Escape')
    await expect(editor).toHaveCount(0)
    expect(await warns()).toBe(false)
    await expect(card).toContainText(note.text)

    await card.dblclick()
    await editor.fill('Committed text')
    await editor.press('Escape')
    await expect(editor).toHaveCount(0)
    await expect.poll(async () => (await (await request.get(api)).json()).objects[0].text).toBe('Committed text')
    await expect.poll(warns).toBe(false)

    await card.dblclick()
    await editor.fill('Uncommitted text')
    await expect(editor).toBeFocused()
    const dialogs: string[] = []
    page.once('dialog', async dialog => {
      dialogs.push(dialog.type())
      await dialog.accept()
    })
    await page.reload()
    expect(dialogs).toEqual(['beforeunload'])
    await expect(card).toContainText('Committed text')
  })
})

test('replays pending drawing edits once after reload and leaves pending discussions in manual recovery', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    let offline = true
    await page.route(api, route => route.request().method() === 'POST' && offline ? route.abort('internetdisconnected') : route.continue())
    await page.goto(origin + '/boards/' + board.id)
    await chooseTool(page, 'Rectangle')
    await page.mouse.move(260, 250)
    await page.mouse.down()
    await page.mouse.move(420, 350)
    await page.mouse.up()
    await expect(page.getByText('Offline · drawing edits waiting to sync')).toBeVisible()
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await page.getByRole('group', { name: 'Selection tools' }).getByRole('button', { name: 'Style' }).click()
    await page.getByRole('region', { name: 'Selection inspector' }).getByLabel('Stroke width').selectOption('5')
    await page.getByRole('button', { name: 'Close inspector' }).click()
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.mouse.click(750, 250)
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Do not replay this comment')
    await page.getByRole('button', { name: 'Post comment' }).click()
    expect((await (await request.get(api)).json()).objects).toHaveLength(0)
    await page.reload()
    await expect(page.locator('[data-kind="rect"]')).toHaveCount(1)
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Do not replay this comment')
    offline = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect.poll(async () => (await (await request.get(api)).json()).objects).toMatchObject([{ kind: 'rect', stroke: 5 }])
    await page.reload()
    await expect(page.locator('[data-kind="rect"]')).toHaveCount(1)
    expect((await (await request.get(api)).json()).objects).toHaveLength(1)
  })
})

test('recovers conflicts without replacing a collaborator’s intervening edit', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const shape = { id: 'shape', kind: 'rect', x: 100, y: 100, w: 140, h: 100 }
    expect((await request.post(api, { data: { version: board.version, put: [shape] } })).ok()).toBe(true)
    let offline = true
    await page.route(api, route => route.request().method() === 'POST' && offline ? route.abort('internetdisconnected') : route.continue())
    await page.goto(origin + '/boards/' + board.id)
    await page.locator('[data-object="shape"]').click()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByText('Offline · drawing edits waiting to sync')).toBeVisible()
    const saved = await (await request.get(api)).json()
    expect((await request.post(api, { data: { version: saved.version, put: [{ ...shape, x: 900 }] } })).ok()).toBe(true)
    offline = false
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Unsaved drawing edits' })).toBeVisible()
    await expect.poll(async () => (await (await request.get(api)).json()).objects[0].x).toBe(900)
    const download = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Download drawing edits' }).click()
    expect((await download).suggestedFilename()).toBe('scena-unsaved-drawing-edits.json')
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Unsaved drawing edits' })).toBeVisible()
    await page.getByRole('button', { name: 'Discard drawing recovery' }).click()
    await expect(page.getByRole('heading', { name: 'Unsaved drawing edits' })).toBeHidden()
  })
})

test('shares the board background with other viewers and supports undo and reset', async ({ page, browser, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const other = await browser.newPage()
    try {
      await page.goto(origin + '/boards/' + board.id)
      await other.goto(origin + '/boards/' + board.id)
      await page.getByRole('navigation', { name: 'Canvas tools' }).waitFor()
      await page.getByRole('main').focus()
      await page.keyboard.press('Control+/')
      await page.getByRole('dialog', { name: 'Command palette' }).getByRole('button', { name: 'Canvas preferences' }).click()
      const panel = page.getByRole('region', { name: 'Canvas preferences' })
      await panel.getByLabel('Canvas background').fill('#dccbb8')
      await expect.poll(async () => (await (await request.get(api)).json()).background).toBe('#dccbb8')
      await expect(other.getByRole('main')).toHaveCSS('background-color', 'rgb(220, 203, 184)')
      await page.getByRole('button', { name: 'Close canvas preferences' }).click()
      await page.getByRole('button', { name: 'Undo', exact: true }).click()
      await expect.poll(async () => (await (await request.get(api)).json()).background).toBeUndefined()
      await page.getByRole('button', { name: 'Redo', exact: true }).click()
      await expect.poll(async () => (await (await request.get(api)).json()).background).toBe('#dccbb8')
      await page.reload()
      await expect(page.getByRole('main')).toHaveCSS('background-color', 'rgb(220, 203, 184)')
    } finally { await other.close() }
  })
})

test('clears pending drawing recovery if the board role changes to viewer', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    let viewer = false
    let writesAfterReload = 0
    await page.route(api, route => {
      if (route.request().method() === 'POST') {
        if (viewer) writesAfterReload++
        return route.abort('internetdisconnected')
      }
      return viewer ? route.fulfill({ json: { ...board, role: 'viewer' } }) : route.continue()
    })
    await page.goto(origin + '/boards/' + board.id)
    await chooseTool(page, 'Rectangle')
    await page.mouse.click(350, 240)
    await expect(page.getByText('Offline · drawing edits waiting to sync')).toBeVisible()
    viewer = true
    await page.reload()
    await expect(page.getByText('View only', { exact: true })).toBeVisible()
    await expect(page.locator('[data-kind="rect"]')).toHaveCount(0)
    await expect(page.getByRole('heading', { name: 'Unsaved drawing edits' })).toHaveCount(0)
    expect(await page.evaluate(id => sessionStorage.getItem('scena/drafts/boards/' + id + '//drawing'), board.id)).toBeNull()
    expect(writesAfterReload).toBe(0)
  })
})

test('quarantines drawing edits after authentication expires and restores manual recovery', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    let expired = false
    await page.route(api, route => route.request().method() === 'POST' && expired ? route.fulfill({ status: 401, body: 'Authentication expired' }) : route.continue())
    await page.goto(origin + '/boards/' + board.id)
    await chooseTool(page, 'Rectangle')
    expired = true
    await page.mouse.click(350, 240)
    await expect.poll(() => page.evaluate(id => JSON.parse(sessionStorage.getItem('scena/drafts/boards/' + id + '//drawing') ?? 'null')?.conflicts?.length, board.id)).toBe(1)
    expired = false
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Unsaved drawing edits' })).toBeVisible()
    expect((await (await request.get(api)).json()).objects).toHaveLength(0)
    await expect(page.locator('[data-kind="rect"]')).toHaveCount(0)
  })
})

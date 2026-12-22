import { expect, test } from '@playwright/test'
import type { Board, CanvasObject } from '../src/canvas/model'
import { retainPreviewState } from '../src/canvas/model'
import { chooseTool, withBoard } from './canvas-fixture'

const html = '<!doctype html><button onclick="this.textContent = \'Updated\'">Run</button>'

test('anchors marks over live previews and captures the persisted board', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const published = await request.post(origin + '/api/publish', { data: { title: 'Prototype', html } })
    expect(published.ok()).toBe(true)
    const { review_id: review, revision } = await published.json() as { review_id: string, revision: string }
    const api = origin + '/api/boards/' + initial.id
    const url = origin + '/boards/' + initial.id
    const snapshot = async () => await (await request.get(api)).json() as Board
    const artifact: CanvasObject = { id: 'first', kind: 'artifact', review, x: 30, y: 10, w: 360, h: 300 }
    const seed = await request.post(api, { data: { version: initial.version,
      put: [artifact, { ...artifact, id: 'second', x: 500 }] } })
    expect(seed.ok()).toBe(true)
    await page.setViewportSize({ width: 1280, height: 780 })
    await page.goto(url)
    const first = page.locator('article[data-object="first"]')
    const second = page.locator('article[data-object="second"]')
    await expect(first.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts')
    await expect(first.getByRole('status')).toHaveCount(0)
    const interact = first.getByRole('button', { name: 'Interact with preview' })
    await expect(interact).toHaveText('')
    await interact.click()
    await first.frameLocator('iframe').getByRole('button', { name: 'Run' }).click()
    await expect(first.frameLocator('iframe').getByRole('button', { name: 'Updated' })).toBeVisible()
    await expect(second.frameLocator('iframe').getByRole('button', { name: 'Run' })).toBeVisible()
    await expect(page).toHaveTitle('Canvas QA · Scena')
    await first.getByRole('button', { name: 'Exit preview' }).click()

    const focus = first.getByRole('button', { name: 'Focus artifact' })
    const beforeFocus = await first.boundingBox()
    await focus.click()
    const exitFocus = page.locator('.canvas-header').getByRole('button', { name: 'Exit focus' })
    await expect(exitFocus).toHaveText('')
    await expect(exitFocus).toBeFocused()
    await exitFocus.click()
    await expect(focus).toBeFocused()
    await focus.click()
    await expect(second).toBeHidden()
    await expect(first.frameLocator('iframe').getByText('Updated')).toBeVisible()
    await first.frameLocator('iframe').getByRole('button', { name: 'Updated' }).press('Escape')
    await expect(focus).toBeFocused()
    await expect(second).toBeVisible()
    expect(await first.boundingBox()).toEqual(beforeFocus)

    const card = await first.boundingBox()
    if (!card) throw Error('Artifact card is hidden')
    await chooseTool(page, 'Rectangle')
    await page.mouse.move(card.x + 75, card.y + 80)
    await page.mouse.down()
    await page.mouse.move(card.x + 170, card.y + 160, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await snapshot()).objects.find(object => object.kind === 'rect'))
      .toMatchObject({ anchor: 'first', revision, x: 75, y: 80, w: 95, h: 80 })
    const mark = page.locator('g[data-kind="rect"]')
    await expect(mark).toBeVisible()
    const visibleMark = await mark.locator('rect[stroke-width="2.5"]').evaluate(element => {
      const box = element.getBoundingClientRect()
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === element
    })
    expect(visibleMark).toBe(true)

    await chooseTool(page, 'Sticky note')
    await page.mouse.click(card.x + 120, card.y + 175)
    const editor = page.getByRole('textbox', { name: 'Edit sticky note' })
    await editor.fill('Check the action')
    await editor.press('Control+Enter')
    await expect.poll(async () => (await snapshot()).objects.find(object => object.kind === 'note'))
      .toMatchObject({ anchor: 'first', revision, text: 'Check the action' })
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(async () => (await snapshot()).objects.some(object => object.kind === 'note')).toBe(false)
    await page.getByRole('button', { name: 'Redo', exact: true }).click()
    await expect.poll(async () => (await snapshot()).objects.find(object => object.kind === 'note')?.text)
      .toBe('Check the action')

    await page.getByRole('button', { name: 'Select', exact: true }).click()
    const note = page.locator('[data-kind="note"]')
    const noteBounds = await note.boundingBox()
    if (!noteBounds) throw Error('Note is hidden')
    const before = await snapshot()
    const originalNote = before.objects.find(object => object.kind === 'note')!
    await page.mouse.move(noteBounds.x + 40, noteBounds.y + 30)
    await page.mouse.down()
    await page.mouse.move(noteBounds.x + 70, noteBounds.y + 55)
    const remote = await request.post(api, { data: {
      version: before.version, put: [{ ...originalNote, text: 'Edited in another tab' }],
    } })
    expect(remote.ok()).toBe(true)
    await expect(note).toHaveText('Edited in another tab')
    await page.mouse.up()
    await expect.poll(async () => (await snapshot()).objects.find(object => object.id === originalNote.id))
      .toMatchObject({ x: originalNote.x + 30, y: originalNote.y + 25, text: 'Edited in another tab' })

    const version = (await snapshot()).version
    await page.goto(url + '?capture=1&x=0&y=0&zoom=.75&clean=1')
    await expect(page.locator('body')).toHaveAttribute('data-ready', 'true')
    await expect(page.locator('body')).toHaveAttribute('data-version', String(version))
    await expect(page.locator('iframe')).toHaveCount(2)
    await expect(page.locator('[data-kind="rect"], [data-kind="note"], nav')).toHaveCount(0)
  })
})

test('keeps both identical replies after a concurrent save conflict', async ({ page, context, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    const url = origin + '/boards/' + initial.id
    const seed = await request.post(api, { data: { version: initial.version, put: [{
      id: 'feedback', kind: 'thread', x: 100, y: 100, w: 24, h: 24,
      messages: [{ name: 'Reviewer', text: 'Initial feedback' }],
    }] } })
    expect(seed.ok()).toBe(true)

    const other = await context.newPage()
    const versions: number[] = []
    let release!: () => void
    const bothPosted = new Promise<void>(resolve => { release = resolve })
    let conflicts = 0
    for (const tab of [page, other]) {
      tab.on('response', response => {
        if (response.url() === api && response.status() === 409) conflicts++
      })
      await tab.route(api, async route => {
        if (route.request().method() === 'POST' && versions.length < 2) {
          versions.push(route.request().postDataJSON().version)
          if (versions.length === 2) release()
          await bothPosted
        }
        await route.continue()
      })
      await tab.goto(url)
      await tab.getByRole('button', { name: 'Thread 1', exact: true }).click()
      await tab.getByRole('textbox', { name: 'Reply' }).fill('Looks good')
    }
    await Promise.all([page, other].map(tab => tab.getByRole('button', { name: 'Post reply' }).click()))
    await expect.poll(async () => {
      const current = await request.get(api)
      const board = await current.json() as Board
      return board.objects.find(object => object.id === 'feedback')?.messages?.map(message => message.text)
    }).toEqual(['Initial feedback', 'Looks good', 'Looks good'])
    expect(versions).toHaveLength(2)
    expect(versions[0]).toBe(versions[1])
    expect(conflicts).toBe(1)
    await expect(page.getByText('Looks good', { exact: true })).toHaveCount(2)
    await expect(other.getByText('Looks good', { exact: true })).toHaveCount(2)
  })
})

test('creates a canvas in the catalog and rejects an outdated screenshot', async ({ page, request }) => {
  await withBoard(request, async (origin) => {
    await page.goto(origin)
    await page.getByRole('button', { name: 'New canvas' }).click()
    await expect(page.getByRole('heading', { name: 'Untitled canvas' })).toBeVisible()
    const api = origin + '/api' + new URL(page.url()).pathname
    const snapshot = async () => await (await request.get(api)).json() as Board
    const before = await snapshot()
    const note = { id: 'memo', kind: 'note', text: 'Release notes', x: 30, y: 20, w: 196, h: 146 }
    const saved = await request.post(api, { data: { version: before.version, put: [note] } })
    expect(saved.ok()).toBe(true)
    const state = await snapshot()
    const png = await page.screenshot()
    const attach = (key: string) => request.post(api + '/context/memo', {
      headers: { 'Content-Type': 'image/png', 'X-Scena-Context': key }, data: png,
    })
    expect((await attach(before.context_key)).status()).toBe(409)
    expect((await attach(state.context_key)).status()).toBe(204)
    expect((await snapshot()).screenshots).toEqual(['memo'])
    expect(await (await request.get(api + '/context/memo')).body()).toEqual(png)
    await page.getByRole('link', { name: 'Scena catalog' }).click()
    const entry = page.getByRole('listitem').filter({ hasText: 'Untitled canvas' })
    await expect(entry.getByText('Canvas', { exact: true })).toBeVisible()
    await entry.getByRole('link').click()
    await expect(page.getByText('Release notes')).toBeVisible()
    await page.getByText('Release notes').click()
    await expect(page.getByRole('button', { name: 'Attach screenshot' })).toHaveCount(0)
    expect(await (await request.get(api + '/context/memo')).body()).toEqual(png)
  })
})

test('keeps the submitted comment when the canvas rejects an edit', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    await page.goto(origin + '/boards/' + initial.id)
    await page.route(api, route => route.request().method() === 'POST'
      ? route.fulfill({ status: 400, body: 'Invalid board data.' }) : route.continue())
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.mouse.click(300, 300)
    await page.getByRole('textbox', { name: 'Comment' }).fill('Keep the retry plan')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Keep the retry plan')
    await page.reload()
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Keep the retry plan')
    await page.getByRole('button', { name: 'Discard draft' }).click()
    await page.reload()
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeVisible()
    await expect(page.getByLabel('Unsaved text')).toHaveCount(0)
  })
})

test('drops deleted preview state and keeps surviving cards intact', () => {
  const bounds = { x: 0, y: 0, w: 320, h: 240 }
  const objects = new Map<string, CanvasObject>([
    ['kept', { ...bounds, id: 'kept', kind: 'artifact', review: 'review' }],
    ['photo', { ...bounds, id: 'photo', kind: 'image', image: 'image' }],
    ['changed', { ...bounds, id: 'changed', kind: 'note' }],
  ])
  const previous = { kept: { revision: 'a' }, photo: { revision: 'b' }, removed: { revision: 'c' }, changed: { revision: 'd' } }
  const current = retainPreviewState(previous, objects)
  expect(current).toEqual({ kept: previous.kept, photo: previous.photo })
  expect(current.kept).toBe(previous.kept)
  expect(previous.removed.revision).toBe('c')
  expect(retainPreviewState(current, objects)).toBe(current)
  expect(retainPreviewState(current, new Map())).toEqual({})
})

test('keeps an Alt-drag preview ready when a peer edits the board mid-drag', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const published = await request.post(origin + '/api/publish', { data: { title: 'Prototype', html } })
    const { review_id: review } = await published.json()
    const snapshot = async () => await (await request.get(api)).json() as Board
    const card = { id: 'original', kind: 'artifact', x: 0, y: 0, w: 260, h: 220, review }
    expect((await request.post(api, { data: { version: board.version, put: [card] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const original = page.locator('article[data-object="original"]')
    await expect(original.frameLocator('iframe').getByText('Run')).toBeVisible()
    const box = (await original.boundingBox())!
    const x = box.x + box.width / 2, y = box.y + box.height / 2
    await page.keyboard.down('Alt')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 310, y, { steps: 6 })
    const copy = page.locator('article[data-kind="artifact"]:not([data-object="original"])')
    await expect(copy.frameLocator('iframe').getByText('Run')).toBeVisible()
    await expect(copy.getByRole('status')).toHaveCount(0)
    const peer = { id: 'peer', kind: 'note', x: -200, y: 0, w: 150, h: 150, text: 'Peer edit' }
    expect((await request.post(api, { data: { version: (await snapshot()).version, put: [peer] } })).ok()).toBe(true)
    await expect(page.getByText('Peer edit')).toBeVisible()
    await page.mouse.up()
    await page.keyboard.up('Alt')
    await expect.poll(async () => (await snapshot()).objects.length).toBe(3)
    await page.getByRole('group', { name: 'Selection tools' }).getByRole('button', { name: 'Comment on selection' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Review the copy')
    await page.getByRole('checkbox', { name: 'Send to agent', exact: true }).check()
    await expect(page.getByRole('button', { name: 'Post and send', exact: true })).toBeEnabled()
  })
})

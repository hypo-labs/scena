import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import type { Board, CanvasObject } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

const firstThread: CanvasObject = {
  id: 'first', kind: 'thread', x: 100, y: 100, w: 24, h: 24,
  messages: [{ name: 'Reviewer', text: 'First conversation' }],
}

async function seedThreads(request: APIRequestContext, api: string, board: Board, ...threads: CanvasObject[]) {
  expect((await request.post(api, { data: { version: board.version, put: threads } })).ok()).toBe(true)
}

async function newComment(page: Page, x = 300, y = 300) {
  await page.getByRole('button', { name: 'Comment', exact: true }).click()
  await page.mouse.click(x, y)
  const field = page.getByRole('textbox', { name: 'Comment', exact: true })
  await expect(field).toBeVisible()
  return field
}

async function setAccessMode(page: Page, url: string, mode: 'local' | 'board-share' | 'authenticated') {
  await page.route(url, async route => {
    const response = await route.fetch()
    const headers = response.headers()
    delete headers['content-length']
    delete headers['content-encoding']
    const body = (await response.text()).replace(/<meta name="scena-access" content="[^"]*">/, '')
      .replace('<head>', `<head><meta name="scena-access" content="${mode}">`)
    await route.fulfill({ status: response.status(), headers, body })
  })
}

test('keeps separate reply drafts when switching and closing conversations', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await seedThreads(request, origin + '/api/boards/' + board.id, board, firstThread,
      { ...firstThread, id: 'second', x: 300, messages: [{ name: 'Reviewer', text: 'Second conversation' }] })
    await page.goto(origin + '/boards/' + board.id)
    const first = page.getByRole('button', { name: 'Thread 1', exact: true })
    const second = page.getByRole('button', { name: 'Thread 2', exact: true })
    const reply = page.getByRole('textbox', { name: 'Reply' })
    await first.click()
    await reply.fill('Reply for the first conversation')
    await second.click()
    await expect(reply).toHaveValue('')
    await reply.fill('Reply for the second conversation')
    await page.getByRole('button', { name: 'Close thread' }).click()
    await expect(reply).toBeHidden()
    await first.click()
    await expect(reply).toHaveValue('Reply for the first conversation')
    await second.click()
    await expect(reply).toHaveValue('Reply for the second conversation')
  })
})

test('recovers abandoned comments and starts with empty text at the next target', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.goto(origin + '/boards/' + board.id)
    const comment = await newComment(page)
    await comment.fill('Text for the first point')
    await newComment(page, 500)
    await expect(comment).toHaveValue('')
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Text for the first point')
    await page.getByRole('button', { name: 'Discard draft' }).click()
    await comment.fill('Text for the second point')
    await page.getByRole('button', { name: 'Close thread' }).click()
    await expect(comment).toBeHidden()
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Text for the second point')
  })
})

test('recovers submitted offline comments and replies after reload without reposting', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    await seedThreads(request, api, board, firstThread)
    let writes = 0
    let offline = false
    await page.route(api, async route => {
      if (offline) return route.abort('internetdisconnected')
      if (route.request().method() !== 'POST') return route.continue()
      writes++
      await route.abort('internetdisconnected')
    })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Thread 1', exact: true }).click()
    await page.getByRole('textbox', { name: 'Reply' }).fill('Reply written offline')
    await page.getByRole('button', { name: 'Post reply' }).click()
    await expect(page.getByText('Reconnecting…', { exact: true })).toBeVisible()
    await (await newComment(page)).fill('Comment written offline')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByRole('article', { name: 'Conversation' })).toContainText('Comment written offline')
    offline = true
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Reconnecting…' })).toBeVisible()
    const recovery = page.getByLabel('Unsaved text')
    await expect(recovery).toBeHidden()
    offline = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(recovery).toHaveValue('Reply written offline')
    const writesAfterReload = writes
    await page.getByRole('button', { name: 'Discard draft' }).click()
    await expect(recovery).toHaveValue('Comment written offline')
    await page.getByRole('button', { name: 'Discard draft' }).click()
    await expect(recovery).toBeHidden()
    await expect(page.getByRole('button', { name: 'Thread 1', exact: true })).toBeVisible()
    expect(writes).toBe(writesAfterReload)
    const saved: Board = await (await request.get(api)).json()
    expect(saved.objects).toEqual([firstThread])
  })
})

for (const kind of ['comment', 'reply'] as const) {
  test(`recognizes a saved ${kind} after a lost response and reload`, async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const api = origin + '/api/boards/' + board.id
      if (kind === 'reply') await seedThreads(request, api, board, firstThread)
      const writes: { original: boolean, body: { version: number, put: CanvasObject[] } }[] = []
      await page.route(api, async route => {
        const post = route.request()
        if (post.method() !== 'POST') return route.continue()
        writes.push({ original: post.headers()['x-original-document'] === '1', body: post.postDataJSON() })
        if (writes.length === 1) expect((await route.fetch()).ok()).toBe(true)
        await route.abort('failed')
      })
      await page.goto(origin + '/boards/' + board.id)
      // SSE can trigger a retry while reload is pending. Only this document tags its requests.
      await page.evaluate(() => {
        const send = window.fetch
        window.fetch = (input, init) => {
          const headers = new Headers(init?.headers)
          headers.set('X-Original-Document', '1')
          return send(input, { ...init, headers })
        }
      })
      if (kind === 'reply') {
        await page.getByRole('button', { name: 'Thread 1', exact: true }).click()
        await page.getByRole('textbox', { name: 'Reply' }).fill('Keep this once')
      } else {
        await (await newComment(page)).fill('Keep this once')
      }
      await page.getByRole('button', { name: 'Post ' + kind }).click()
      await expect(page.getByText('Reconnecting…', { exact: true })).toBeVisible()
      await page.reload()
      await page.getByRole('button', { name: 'Thread 1', exact: true }).click()
      await expect(page.getByText('Keep this once', { exact: true })).toHaveCount(1)
      await expect(page.getByLabel('Unsaved text')).toHaveCount(0)
      const saved: Board = await (await request.get(api)).json()
      const submitted = writes[0]!.body
      const messageId = submitted.put[0]?.messages?.at(-1)?.id
      expect(messageId).toBeTruthy()
      expect(saved.version).toBe(submitted.version + 1)
      expect(saved.objects).toHaveLength(1)
      expect(saved.objects[0]?.messages?.filter(message => message.text === 'Keep this once'))
        .toEqual([expect.objectContaining({ id: messageId })])
      for (const write of writes) expect(write).toEqual({ original: true, body: submitted })
    })
  })
}

test('clears the recovered text when board access is revoked', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const url = origin + '/boards/' + board.id
    let allowed = true
    await page.route(api, route => allowed ? route.continue() : route.fulfill({ status: 403 }))
    await page.goto(url)
    await (await newComment(page)).fill('Draft before revocation')
    await page.getByRole('button', { name: 'Close thread' }).click()
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Draft before revocation')
    allowed = false
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(page.getByRole('heading', { name: 'This canvas is unavailable.' })).toBeVisible()
    await expect(page.getByLabel('Unsaved text')).toHaveCount(0)
    allowed = true
    await page.reload()
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeEnabled()
    await expect(page.getByLabel('Unsaved text')).toHaveCount(0)
  })
})

for (const mode of ['local', 'board-share'] as const) {
  test(`clears ${mode} drafts when a different capability replaces the current one`, async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const url = origin + '/boards/' + board.id
      await setAccessMode(page, url, mode)
      await page.goto(url + '#' + 'a'.repeat(64))
      await (await newComment(page)).fill('Text from the first link')
      await page.getByRole('button', { name: 'Close thread' }).click()
      await page.reload()
      await expect(page.getByLabel('Unsaved text')).toHaveValue('Text from the first link')
      await page.evaluate(() => { location.hash = 'b'.repeat(64) })
      await expect(page.getByLabel('Unsaved text')).toHaveCount(0)
      await expect(await newComment(page)).toHaveValue('')
    })
  })
}

test('recovers only pending submissions from the signed-in user', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const url = origin + '/boards/' + board.id
    const api = origin + '/api/boards/' + board.id
    let user = 'first-account'
    await setAccessMode(page, url, 'authenticated')
    await page.route(origin + '/api/auth/session', route => route.fulfill({
      json: { providers: [], authenticated: true, csrf_token: 'test', user: { id: user, name: user, email: null } },
    }))
    await page.route(api, route => route.request().method() === 'POST' ? route.abort('internetdisconnected') : route.continue())
    await page.goto(url)
    await (await newComment(page)).fill('Only the first account can recover this text')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await expect(page.getByText('Reconnecting…', { exact: true })).toBeVisible()

    user = 'second-account'
    await page.reload()
    await expect(page.getByRole('button', { name: 'Comment', exact: true })).toBeEnabled()
    await expect(page.getByLabel('Unsaved text')).toHaveCount(0)

    user = 'first-account'
    await page.reload()
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Only the first account can recover this text')
  })
})

test('restores unsent replies across reload and recovers their text if the thread disappears', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    await seedThreads(request, api, board, firstThread)
    await page.goto(origin + '/boards/' + board.id)
    const pin = page.getByRole('button', { name: 'Thread 1', exact: true })
    const reply = page.getByRole('textbox', { name: 'Reply' })
    await pin.click()
    await reply.fill('Keep this reply')
    await page.reload()
    await pin.click()
    await expect(reply).toHaveValue('Keep this reply')
    const { version } = await (await request.get(api)).json()
    expect((await request.post(api, { data: { version, remove: [firstThread.id] } })).ok()).toBe(true)
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Keep this reply')
    await page.getByRole('button', { name: 'Discard draft' }).click()
    await (await newComment(page)).fill('Still typing')
    await page.reload()
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Still typing')
  })
})

test('an unavailable object does not erase unrelated queued comments', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    let reject!: () => void
    const response = new Promise<void>(resolve => { reject = resolve })
    let first = true
    await page.route(api, async route => {
      if (!first || route.request().method() !== 'POST') return route.continue()
      first = false
      await response
      await route.fulfill({ status: 404 })
    })
    await page.goto(origin + '/boards/' + board.id)
    await (await newComment(page)).fill('Rejected edit')
    await page.getByRole('button', { name: 'Post comment' }).click()
    await (await newComment(page, 530)).fill('Independent comment')
    await page.getByRole('button', { name: 'Post comment' }).click()
    reject()
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Rejected edit')
    await expect.poll(async () => (await (await request.get(api)).json()).objects)
      .toMatchObject([{ messages: [{ text: 'Independent comment' }] }])
  })
})

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`a canvas manager uses the shared access panel at ${viewport.width}px`, async ({ page, request }) => {
    await page.setViewportSize(viewport)
    await withBoard(request, async (origin, board) => {
      const url = origin + '/boards/' + board.id
      const api = origin + '/api/boards/' + board.id
      await setAccessMode(page, url, 'authenticated')
      await page.route(origin + '/api/auth/session', route => route.fulfill({
        json: { providers: [], authenticated: true, csrf_token: 'test', user: { id: 'owner', name: 'Owner', email: null } },
      }))
      await page.route(api, route => route.fulfill({ json: { ...board, manage_access: true } }))
      let role = 'viewer'
      await page.route(api + '/access/grants/peer', async route => {
        const payload = route.request().postDataJSON()
        expect(payload).toMatchObject({ manage_access: false })
        role = payload.role
        return route.fulfill({ status: 204 })
      })
      await page.route(api + '/access', route => route.fulfill({ json: {
        organization_id: 'org-1', organization_name: 'Design Lab',
        audience: 'specific', organization_role: 'viewer', requests: [], invitations: [],
        publication: null, can_publish_publicly: false,
        people: [{ id: 'peer', name: 'Alex', email: null, role, manage_access: false }],
      } }))
      await page.route(api + '/access/people?*', route => route.fulfill({
        json: { people: [{ id: 'new', name: 'New Person', email: null }] },
      }))
      await page.goto(url)
      await page.getByRole('button', { name: 'Share', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Share', exact: true })
      await expect(dialog).toBeVisible()
      await expect(dialog).toContainText('Design Lab')
      await expect(dialog).toContainText('Restricted')
      const grant = dialog.getByRole('button', { name: 'Direct access for Alex' })
      const menu = dialog.getByRole('menu', { name: 'Direct access for Alex' })
      await expect(grant).toHaveText('Viewer')
      await grant.click()
      await expect(menu.getByRole('menuitemradio', { name: 'Viewer' })).toBeChecked()
      await menu.getByRole('menuitemradio', { name: 'Editor' }).click()
      await expect.poll(() => role).toBe('editor')
      await expect(grant).toHaveText('Editor')
      await grant.click()
      await menu.getByRole('menuitem', { name: 'Remove access' }).click()
      await expect(dialog.getByRole('group', { name: 'Remove access' })).toContainText('lose access to this canvas')
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(grant).toBeFocused()
      expect(role).toBe('editor')
      await dialog.getByRole('button', { name: 'Add people' }).click()
      await expect(page.getByRole('dialog', { name: 'Add people' })).toBeVisible()
      await expect(page.getByText('New Person')).toBeVisible()
      await page.getByRole('combobox', { name: 'Grant access through' }).selectOption('invite')
      await expect(page.getByRole('option', { name: 'Sign-in and review invitation' })).toHaveCount(0)
      await expect(page.getByText(/canvas manager must then approve/)).toBeVisible()
      await page.getByRole('button', { name: 'Close access panel' }).click()
      await expect(page.getByRole('dialog')).toBeHidden()
    })
  })
}

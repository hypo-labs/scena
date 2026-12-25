import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import type { Board } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

test('closes the choices when the last agent leaves and restores keyboard focus', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const session = '1a50cf03-b929-4fff-bda9-657a500f7377'
    async function connect() {
      expect((await request.post(api + '/presence', { data: { session, agent: true, name: 'Codex' } })).ok()).toBe(true)
    }
    async function leave() {
      expect((await request.post(api + '/presence', { data: { session, leave: true } })).ok()).toBe(true)
    }
    await connect()
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.mouse.click(310, 300)
    const comment = page.getByRole('textbox', { name: 'Comment', exact: true })
    const send = page.getByRole('checkbox', { name: 'Send to agent' })
    const choose = page.getByRole('button', { name: 'Choose agent' })
    const choices = page.getByRole('group', { name: 'Agent choices' })
    await comment.fill('Keep my draft')
    await send.check()
    await choose.click()
    await expect(choices).toBeVisible()
    await leave()
    await expect(choices).toHaveCount(0)
    await expect(choose).toHaveCount(0)
    await expect(send).toBeFocused()
    await connect()
    await expect(choose).toHaveAttribute('aria-expanded', 'false')
    await choose.click()
    await choices.getByRole('button', { name: /Codex/ }).click()
    await leave()
    await expect(page.getByRole('alert')).toHaveText('Session ended. Choose another agent or use the default.')
    await page.getByRole('button', { name: 'Change agent' }).press('Enter')
    await choices.getByRole('button', { name: /Any available agent/ }).press('Enter')
    await expect(send).toBeFocused()
    await expect(choices).toHaveCount(0)
    await expect(comment).toHaveValue('Keep my draft')
    await expect(page.getByRole('button', { name: 'Post and send' })).toBeEnabled()
  })
})

test('excludes a rejected session until its presence changes', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const first = '1a50cf03-b929-4fff-bda9-657a500f7377'
    const second = '1b50cf03-b929-4fff-bda9-657a500f7377'
    for (const [session, name] of [[first, 'Codex'], [second, 'Claude']]) {
      expect((await request.post(api + '/presence', { data: { session, agent: true, name } })).ok()).toBe(true)
    }
    await page.route(api + '/requests', async route => {
      if (route.request().method() === 'POST' && route.request().postDataJSON().agent_session === first) {
        return route.fulfill({ status: 409, body: 'The selected agent session is no longer available.' })
      }
      await route.continue()
    })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.mouse.click(310, 300)
    const comment = page.getByRole('textbox', { name: 'Comment', exact: true })
    const choose = page.getByRole('button', { name: 'Choose agent' })
    const change = page.getByRole('button', { name: 'Change agent' })
    const choices = page.getByRole('group', { name: 'Agent choices' })
    const codex = choices.getByRole('button', { name: /Codex/ })
    const submit = page.getByRole('button', { name: 'Post and send' })
    await comment.fill('Keep the context')
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await choose.click()
    await codex.click()
    await submit.click()
    await expect(page.getByRole('alert')).toHaveText('Session ended. Choose another agent or use the default.')
    await expect(submit).toBeDisabled()
    await expect(page.getByRole('button', { name: 'Follow Codex' })).toBeVisible()
    await change.click()
    await expect(codex).toHaveCount(0)
    await choices.getByRole('button', { name: /Any available agent/ }).click()
    await choose.click()
    await expect(codex).toHaveCount(0)
    await choices.getByRole('button', { name: /Claude/ }).click()
    await expect(comment).toHaveValue('Keep the context')
    await submit.click()
    await expect(comment).toBeHidden()
    const { requests } = await (await request.get(api + '/requests')).json()
    expect(requests).toMatchObject([{ agent_session: second }])
  })
})

test('posts once after a lost receipt and links both requests to one conversation', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const note = { id: 'memo', kind: 'note', text: 'Margins', x: 0, y: 0, w: 180, h: 120 }
    await request.post(api, { data: { version: board.version, put: [note] } })
    const submitted: string[] = []
    await page.route(api + '/requests', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      submitted.push(route.request().postDataJSON().attempt)
      if (submitted.length === 2) return route.fulfill({ status: 403 })
      if (submitted.length > 1) return route.continue()
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    })
    await page.goto(origin + '/boards/' + board.id)
    await page.locator('[data-kind="note"]').click()
    await page.getByRole('button', { name: 'Comment on selection' }).click()
    const comment = page.getByRole('textbox', { name: 'Comment', exact: true })
    const send = page.getByRole('checkbox', { name: 'Send to agent' })
    await comment.fill('Align this')
    await send.check()
    await expect(page.getByText('No agent connected. The request will wait on this canvas.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Choose agent' })).toHaveCount(0)
    await expect(comment).toHaveValue('Align this')
    await comment.fill('Align left')
    await send.uncheck()
    await expect(comment).toHaveValue('Align left')
    await send.check()
    const submit = page.getByRole('button', { name: 'Post and send' })
    await submit.click()
    await page.getByRole('button', { name: 'Retry request' }).click()
    await expect(page.getByText('Restore access before retrying this request.')).toBeVisible()
    await page.getByRole('button', { name: 'Retry request' }).click()
    await expect.poll(() => submitted.length).toBe(3)
    expect(new Set(submitted).size).toBe(1)
    const reply = page.getByRole('textbox', { name: 'Reply', exact: true })
    await reply.fill('Keep this color')
    await send.check()
    await submit.click()
    await expect(reply).toHaveValue('')
    const { objects } = await (await request.get(api)).json()
    const threads = objects.filter((item: { kind: string }) => item.kind === 'thread')
    expect(threads).toHaveLength(1)
    expect(threads[0]).toMatchObject({ anchor: 'memo', messages: [{ text: 'Align left' }, { text: 'Keep this color' }] })
    const { requests } = await (await request.get(api + '/requests')).json()
    expect(requests).toHaveLength(2)
    for (const item of requests) expect(item.canvas_thread).toBe(threads[0].id)
    await page.getByRole('button', { name: 'Close thread', exact: true }).click()
    await page.getByRole('button', { name: 'Threads', exact: true }).click()
    const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
    await inbox.getByRole('button', { name: 'Filter by agent' }).click()
    const link = inbox.getByRole('button', { name: /Align left/ })
    await expect(link).toHaveCount(1)
    await link.click()
    await expect(page.getByText('Waiting for agent', { exact: true }).first()).toBeVisible()
    await expect(reply).toBeVisible()
  })
})

test('sends a free pin on a phone without selecting an object', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.mouse.click(210, 300)
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Leave room here')
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await page.getByRole('button', { name: 'Post and send' }).click()
    await expect(page.getByRole('textbox', { name: 'Reply', exact: true })).toBeVisible()
    const { objects } = await (await request.get(origin + '/api/boards/' + board.id)).json()
    expect(objects).toMatchObject([{ kind: 'thread', messages: [{ text: 'Leave room here' }] }])
  })
})

test('offers one comment action on a sticky and keeps ordinary comments outside the queue', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const note = { id: 'memo', kind: 'note', text: 'Margins', x: 0, y: 0, w: 180, h: 120 }
    await request.post(api, { data: { version: board.version, put: [note] } })
    await page.goto(origin + '/boards/' + board.id)
    await page.locator('[data-kind="note"]').click()
    const toolbar = page.getByRole('group', { name: 'Selection tools' })
    await expect(toolbar.getByRole('button', { name: 'Send to agent' })).toHaveCount(0)
    await toolbar.getByRole('button', { name: 'Comment on selection' }).click()
    const send = page.getByRole('checkbox', { name: 'Send to agent' })
    await expect(send).not.toBeChecked()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Discuss here')
    await page.getByRole('button', { name: 'Post comment' }).click()
    const reply = page.getByRole('textbox', { name: 'Reply', exact: true })
    await expect(reply).toBeVisible()
    await expect(reply).toHaveCSS('height', '44px')
    await expect(send).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Post reply' })).toHaveCount(0)
    await reply.focus()
    await expect(reply).toHaveCSS('height', '84px')
    await expect(send).not.toBeChecked()
    await expect(page.getByRole('button', { name: 'Post reply' })).toBeDisabled()
    await page.getByRole('heading', { name: 'Thread #1' }).focus()
    await expect(reply).toHaveCSS('height', '44px')
    await expect(send).toHaveCount(0)
    await reply.fill('Keep this reply')
    await page.getByRole('heading', { name: 'Thread #1' }).focus()
    await expect(reply).toHaveValue('Keep this reply')
    await expect(reply).toHaveCSS('height', '84px')
    await expect(send).not.toBeChecked()
    await page.getByRole('button', { name: 'Post reply' }).click()
    await expect(reply).toHaveValue('')
    await expect(reply).toHaveCSS('height', '44px')
    expect((await (await request.get(api + '/requests')).json()).requests).toEqual([])
    await expect(page.getByRole('button', { name: 'Recent requests' })).toHaveCount(0)
    await reply.focus()
    await reply.press('Escape')
    await expect(reply).toHaveCSS('height', '44px')
    const editor = page.locator('[data-agent-panel]')
    await expect(editor).toBeFocused()
    await editor.press('Escape')
    await expect(reply).toHaveCount(0)
  })
})

test.describe('reply editor on touch', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('keeps the empty reply expanded while the send label receives a tap', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const api = origin + '/api/boards/' + board.id
      const thread = { id: 'feedback', kind: 'thread', x: 100, y: 100, w: 24, h: 24,
        messages: [{ name: 'Reviewer', text: 'Initial feedback' }] }
      expect((await request.post(api, { data: { version: board.version, put: [thread] } })).ok()).toBe(true)
      await page.goto(origin + '/boards/' + board.id)
      await page.getByRole('button', { name: 'Thread 1', exact: true }).tap()
      const reply = page.getByRole('textbox', { name: 'Reply', exact: true })
      const label = page.locator('label.canvas-discuss-option')
      const checkbox = page.getByRole('checkbox', { name: 'Send to agent' })
      await reply.tap()
      // Reproduce a browser blurring the textarea before the label's click reaches the checkbox.
      await label.evaluate(node => node.addEventListener('pointerdown', () => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      }, { once: true }))
      await label.tap({ position: { x: 80, y: 20 } })
      await expect(checkbox).toBeChecked()
      await expect(page.getByRole('button', { name: 'Post and send' })).toBeDisabled()
      await label.tap({ position: { x: 80, y: 20 } })
      await expect(checkbox).not.toBeChecked()
      await page.getByRole('heading', { name: 'Thread #1' }).tap()
      await expect(reply).toHaveCSS('height', '44px')
      await expect(checkbox).toHaveCount(0)
      await reply.tap()
      await page.getByRole('button', { name: 'Resolve', exact: true }).tap()
      await expect(page.getByRole('button', { name: 'Reopen', exact: true })).toBeVisible()
      await expect(reply).toHaveCSS('height', '44px')
    })
  })
})

test('reconciles a combined post after a lost receipt and reload', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    await page.route(api + '/requests', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.mouse.click(310, 300)
    for (const label of ['Comment', 'Reply']) {
      await page.getByRole('textbox', { name: label, exact: true }).fill('Save ' + label)
      await page.getByRole('checkbox', { name: 'Send to agent' }).check()
      await page.getByRole('button', { name: 'Post and send' }).click()
      await expect(page.getByRole('button', { name: 'Retry request' })).toBeVisible()
      await page.reload()
      await page.getByRole('button', { name: 'Thread 1', exact: true }).click()
      await expect(page.getByText('Save ' + label, { exact: true })).toHaveCount(1)
      await expect(page.getByLabel('Unsaved text')).toHaveCount(0)
      await expect(page.getByRole('textbox', { name: 'Reply', exact: true })).toHaveValue('')
    }
  })
})

test('stops retrying an already posted discussion after its receipt expires', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    let posts = 0
    await page.route(origin + '/api/boards/' + board.id + '/requests', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      if (++posts === 1) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort('failed')
      }
      await route.fulfill({ status: 410, body: 'Discussion posted; receipt expired' })
    })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.mouse.click(310, 300)
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Already saved')
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await page.getByRole('button', { name: 'Post and send' }).click()
    await page.getByRole('button', { name: 'Retry request' }).click()
    await expect(page.getByText('Receipt expired')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Retry request' })).toHaveCount(0)
    expect(posts).toBe(2)
  })
})

for (const lost of [false, true]) test('closing a new pin during a send leaves no unposted text, lost receipt ' + lost, async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    await page.route(api + '/requests', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      await wait
      if (lost) {
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort('failed')
      }
      await route.continue()
    })
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.mouse.click(310, 300)
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Save once')
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await page.getByRole('button', { name: 'Post and send' }).click()
    await page.getByRole('button', { name: 'Close thread', exact: true }).click()
    release()
    await expect(page.getByRole('button', { name: 'Thread 1', exact: true })).toBeVisible()
    await expect(page.getByLabel('Unsaved text')).toHaveCount(0)
    await expect(page.getByRole('textbox', { name: 'Reply', exact: true })).toHaveCount(0)
  })
})

async function composeHtmlHandoff(page: Page, request: APIRequestContext, origin: string, board: Board) {
  const api = origin + '/api/boards/' + board.id
  const published = await request.post(origin + '/api/publish', { data: {
    title: 'Retry', html: '<!doctype html><button id="save" data-scena-anchor>Save</button>',
  } })
  const { review_id: review } = await published.json()
  const placement = { id: 'sample', kind: 'artifact', review, x: 20, y: 20, w: 540, h: 380 }
  expect((await request.post(api, { data: { version: board.version, put: [placement] } })).ok()).toBe(true)
  await page.goto(origin + '/boards/' + board.id)
  const card = page.locator('[data-object="sample"]')
  await card.getByRole('button', { name: 'Comment on artifact' }).click()
  await expect(card.getByRole('button', { name: 'Select element', exact: true })).toHaveAttribute('aria-busy', 'false')
  const save = card.locator('iframe').contentFrame().getByRole('button', { name: 'Save' })
  await save.focus()
  await save.press('Enter')
  const dialog = page.locator('.canvas-review-overlay dialog')
  await dialog.getByRole('textbox', { name: 'Comment', exact: true }).fill('Keep the change')
  await dialog.getByRole('checkbox', { name: 'Send to agent' }).check()
  return { api, review, card, dialog }
}

test('a signed-in HTML comment survives a lost receipt and a rejected retry without storing its text', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.context().grantPermissions(['local-network-access'], { origin })
    // Stub the signed-in shell and preview permission. The server handles both writes.
    await page.route(origin + '/boards/' + board.id, async route => {
      const response = await route.fetch()
      await route.fulfill({ response, body: (await response.text()).replace('content="hosted"', 'content="authenticated"') })
    })
    await page.route(origin + '/api/auth/session', route => route.fulfill({ json: {
      providers: [], authenticated: true, csrf_token: 'test', user: { id: 'reviewer', name: 'Reviewer', email: null },
    } }))
    await page.route(origin + '/api/reviews/*?defer_preview=true', async route => {
      const snapshot = await (await route.fetch()).json()
      const preview = new URL(snapshot.preview)
      preview.searchParams.set('ticket', 'a'.repeat(64))
      await route.fulfill({ json: { ...snapshot, preview: preview.href, role: 'commenter',
        capabilities: { comment: true, edit: false, manage_access: false } } })
    })
    const { api, review, dialog } = await composeHtmlHandoff(page, request, origin, board)
    const reviewApi = origin + '/api/reviews/' + review
    const posts: unknown[] = []
    let sends = 0
    page.on('request', operation => {
      if (operation.url() === api + '/requests' && operation.method() === 'POST') sends++
    })
    await page.route(reviewApi + '/threads', async route => {
      expect(route.request().headers()['x-scena-csrf']).toBe('test')
      posts.push(route.request().postDataJSON())
      if (posts.length === 2) return route.fulfill({ status: 403 })
      if (posts.length > 2) return route.continue()
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    })
    await dialog.getByRole('button', { name: 'Post and send' }).click()
    const retry = dialog.getByRole('button', { name: 'Retry comment' })
    await retry.click()
    await expect(retry).toBeEnabled()
    expect(sends).toBe(0)
    expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toContain('Keep the change')
    await retry.click()
    await expect(page.locator('.agent-notice, .agent-thread-notice').filter({ hasText: 'Waiting for agent' })).toBeVisible()
    expect(posts).toEqual([posts[0], posts[0], posts[0]])
    expect(sends).toBe(1)
    const { threads } = await (await request.get(reviewApi)).json()
    expect(threads).toMatchObject([{ body: 'Keep the change' }])
    const { requests } = await (await request.get(api + '/requests')).json()
    expect(requests).toMatchObject([{ review_thread: { review, thread: threads[0].thread } }])
  })
})

for (const stage of ['review refresh', 'context check', 'full queue', 'expired sign-in']) test(`resumes an HTML handoff explicitly after reload during ${stage}`, async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const { api, review, card, dialog } = await composeHtmlHandoff(page, request, origin, board)
    const reviewApi = origin + '/api/reviews/' + review
    const queue = api + '/requests'
    let posted = false
    let sends = 0
    page.on('response', response => {
      if (response.url() === reviewApi + '/threads' && response.ok()) posted = true
    })
    page.on('request', operation => {
      if (operation.url() === queue && operation.method() === 'POST') sends++
    })
    const rejection = stage === 'full queue' ? 429 : stage === 'expired sign-in' ? 401 : undefined
    const endpoint = rejection ? queue : stage === 'review refresh' ? reviewApi : queue + '/context'
    // Hold the first read after the comment receipt until navigation cancels it.
    let interrupt!: () => void
    const interrupted = new Promise<void>(resolve => { interrupt = resolve })
    await page.route(endpoint, route => {
      if (!posted || (rejection && route.request().method() !== 'POST')) return route.continue()
      interrupt()
      if (rejection) return route.fulfill({ status: rejection })
    })
    await dialog.getByRole('button', { name: 'Post and send' }).click()
    if (rejection) {
      await expect(dialog.getByText(rejection === 429 ? /Too many requests/ : /no longer access/)).toBeVisible()
    }
    await interrupted
    // Removing interception can release the blocked request in the old document.
    // Allow reads from the new document as soon as the main frame navigates.
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) posted = false
    })
    const pin = card.getByRole('button', { name: 'Thread 1: Save', exact: true })
    const resume = dialog.getByRole('button', { name: 'Resume request' })
    await page.reload()
    await page.unroute(endpoint)
    await pin.click()
    await expect(dialog.getByText('Comment posted. Agent request not sent.')).toBeVisible()
    await resume.click()
    const send = dialog.getByRole('button', { name: 'Send request', exact: true })
    await expect(send).toBeEnabled()
    expect(sends).toBe(rejection ? 1 : 0)
    await send.click()
    await expect(page.locator('.agent-notice, .agent-thread-notice').filter({ hasText: 'Waiting for agent' })).toBeVisible()
    await page.reload()
    await pin.click()
    await expect(dialog.getByRole('article', { name: 'Conversation' })).toContainText('Keep the change')
    await expect(resume).toHaveCount(0)
    expect(sends).toBe(rejection ? 2 : 1)
    const { threads } = await (await request.get(reviewApi)).json()
    expect(threads).toMatchObject([{ body: 'Keep the change' }])
    const { requests } = await (await request.get(queue)).json()
    expect(requests).toMatchObject([{ selection: ['sample'], review_thread: { review, thread: threads[0].thread } }])
  })
})

for (const retry of ['same tab', 'reload after sign-in', 'rate limited', 'expired receipt']) test(`retrying an HTML handoff after losing the receipt never reposts the comment: ${retry}`, async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const { api, review, card, dialog } = await composeHtmlHandoff(page, request, origin, board)
    const attempts: string[] = []
    await page.route(api + '/requests', async route => {
      if (route.request().method() !== 'POST') return route.continue()
      attempts.push(route.request().postDataJSON().attempt)
      if (retry === 'reload after sign-in' && attempts.length === 2) return route.fulfill({ status: 401 })
      if (retry === 'rate limited' && attempts.length === 2) return route.fulfill({ status: 429 })
      if (retry === 'expired receipt' && attempts.length === 2) {
        return route.fulfill({ status: 410, body: 'Discussion posted; receipt expired' })
      }
      if (attempts.length > 1) return route.continue()
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    })
    await dialog.getByRole('button', { name: 'Post and send' }).click()
    async function reopenHandoff() {
      await expect(dialog.getByRole('button', { name: 'Retry request' })).toBeVisible()
      await page.reload()
      await card.getByRole('button', { name: 'Thread 1: Save', exact: true }).click()
      await dialog.getByRole('button', { name: 'Send to agent', exact: true }).click()
      await expect(dialog.getByRole('button', { name: 'Retry request' })).toBeVisible()
    }
    if (retry !== 'same tab') {
      await reopenHandoff()
      expect(attempts).toHaveLength(1)
    }
    const interrupted = retry === 'reload after sign-in' || retry === 'rate limited'
    if (interrupted) {
      await dialog.getByRole('button', { name: 'Retry request' }).click()
      await expect(dialog.getByText(retry === 'rate limited' ? /Too many requests/ : /Restore access/)).toBeVisible()
      await reopenHandoff()
      expect(attempts).toHaveLength(2)
    }
    await dialog.getByRole('button', { name: 'Retry request' }).click()
    const status = retry === 'expired receipt' ? 'Receipt expired' : 'Waiting for agent'
    await expect(page.locator('.agent-notice, .agent-thread-notice').filter({ hasText: status })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Retry request' })).toHaveCount(0)
    expect(attempts).toHaveLength(interrupted ? 3 : 2)
    expect(new Set(attempts).size).toBe(1)
    const { threads } = await (await request.get(origin + '/api/reviews/' + review)).json()
    expect(threads).toMatchObject([{ body: 'Keep the change' }])
    const { requests } = await (await request.get(api + '/requests')).json()
    expect(requests).toMatchObject([{ review_thread: { review, thread: threads[0].thread } }])
  })
})

test('recovers a free pin closed after delivery fails before reaching the server', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    await page.route(origin + '/api/boards/' + board.id + '/requests', route =>
      route.request().method() === 'POST' ? route.abort('failed') : route.continue())
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Comment', exact: true }).click()
    await page.mouse.click(310, 300)
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Recover this pin')
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await page.getByRole('button', { name: 'Post and send' }).click()
    await expect(page.getByRole('button', { name: 'Retry request' })).toBeVisible()
    await page.getByRole('button', { name: 'Close thread', exact: true }).click()
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Recover this pin')
  })
})

test('pins a sent comment inside the visible portion of a clipped note', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const frame = { id: 'box', kind: 'frame', text: 'Box', x: 0, y: 0, w: 320, h: 260 }
    const note = { id: 'memo', kind: 'note', text: 'Partially visible', frame: 'box', x: 240, y: 70, w: 180, h: 120 }
    expect((await request.post(api, { data: { version: board.version, put: [frame, note] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    await page.locator('[data-kind="note"]').click({ position: { x: 24, y: 30 } })
    await page.getByRole('button', { name: 'Comment on selection' }).click()
    await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Review the edge')
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await page.getByRole('button', { name: 'Post and send' }).click()
    await expect(page.getByRole('textbox', { name: 'Reply', exact: true })).toBeVisible()
    const { objects } = await (await request.get(api)).json()
    const pin = objects.find((object: { kind: string }) => object.kind === 'thread')
    expect(pin.anchor).toBe(note.id)
    expect(pin.x).toBeGreaterThan(0)
    expect(pin.x + note.x).toBeLessThan(frame.w)
  })
})

test('a late receipt never clears a different pin with identical text', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    let release!: () => void
    const wait = new Promise<void>(resolve => { release = resolve })
    await page.route(api + '/requests', async route => {
      if (route.request().method() === 'POST') await wait
      await route.continue()
    })
    await page.goto(origin + '/boards/' + board.id)
    const newPin = async (x: number) => {
      await page.getByRole('button', { name: 'Comment', exact: true }).click()
      await page.mouse.click(x, 300)
      await page.getByRole('textbox', { name: 'Comment', exact: true }).fill('Fix this')
    }
    await newPin(310)
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await page.getByRole('button', { name: 'Post and send' }).click()
    await page.getByRole('button', { name: 'Close thread', exact: true }).click()
    await newPin(510)
    release()
    await expect(page.getByRole('button', { name: 'Thread 1', exact: true })).toBeVisible()
    await page.reload()
    await expect(page.getByLabel('Unsaved text')).toHaveValue('Fix this')
  })
})

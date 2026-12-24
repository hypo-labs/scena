import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { CanvasObject } from '../src/canvas/model'
import type { Snapshot } from '../src/review/use-review'
import { chooseThreads, withBoard } from './canvas-fixture'

test('keeps comment and focus controls clickable on a clipped artifact card', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const published = await request.post(origin + '/api/publish', { data: {
      title: 'Framed HTML', html: '<!doctype html><button data-scena-anchor>Review me</button>',
    } })
    expect(published.ok()).toBe(true)
    const { review_id: review } = await published.json() as { review_id: string }
    const frame: CanvasObject = { id: 'frame', kind: 'frame', text: 'Review frame', x: 0, y: 0, w: 600, h: 340 }
    const card: CanvasObject = { id: 'card', kind: 'artifact', review, frame: frame.id, x: 24, y: -20, w: 700, h: 440 }
    expect((await request.post(origin + '/api/boards/' + board.id, {
      data: { version: board.version, put: [frame, card] },
    })).ok()).toBe(true)
    await page.setViewportSize({ width: 1280, height: 850 })
    await page.goto(origin + '/boards/' + board.id)

    const artifact = page.locator('article[data-object="card"]')
    const preview = artifact.locator('iframe')
    expect(await preview.evaluate(node => node.clientWidth)).toBe(card.w)
    const box = await artifact.boundingBox()
    if (!box) throw Error('Artifact card is hidden')
    expect(await page.evaluate(({ x, y, width, height }) =>
      document.elementFromPoint(x + width - 10, y + height / 2)?.closest<HTMLElement>('article[data-object]')?.dataset.object,
    box)).toBeUndefined()
    await artifact.getByRole('button', { name: 'Comment on artifact' }).click()
    await expect(artifact.getByRole('button', { name: 'Select element', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await artifact.getByRole('button', { name: 'Exit preview' }).click()
    await artifact.getByRole('button', { name: 'Focus artifact' }).click()
    await expect(page.getByRole('button', { name: 'Exit focus' })).toBeVisible()
  })
})

test('posts to the artifact review from a canvas card and restores the thread after reload', async ({ page, context, request }) => {
  await withBoard(request, async (origin, board) => {
    const published = await request.post(origin + '/api/publish', { data: {
      title: 'Canvas HTML',
      html: '<!doctype html><button id="cutover" data-scena-anchor onclick="this.textContent=\'Cut over complete\'">Cut over</button>',
    } })
    expect(published.ok()).toBeTruthy()
    const { review_id: review } = await published.json() as { review_id: string }
    const placement: CanvasObject = { id: 'migration', kind: 'artifact', review, x: 20, y: 20, w: 700, h: 500 }
    expect((await request.post(origin + '/api/boards/' + board.id, {
      data: { version: board.version, put: [placement] },
    })).ok()).toBeTruthy()
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.goto(origin + '/boards/' + board.id)

    const card = page.locator('[data-object="migration"]')
    const shortcut = card.getByRole('button', { name: 'Comment on artifact' })
    const inspect = card.getByRole('button', { name: 'Select element', exact: true })
    const preview = card.locator('iframe')
    const target = preview.contentFrame().getByRole('button', { name: 'Cut over', exact: true })
    const exit = card.getByRole('button', { name: 'Exit preview' })
    const dialog = page.locator('.canvas-review-overlay dialog')
    await expect(shortcut).toBeEnabled()
    await expect(preview).toHaveAttribute('inert', '')
    await shortcut.click()
    await expect(inspect).toHaveAttribute('aria-pressed', 'true')
    await exit.click()
    await expect(preview).toHaveAttribute('inert', '')
    const interact = card.getByRole('button', { name: 'Interact with preview' })
    await expect(interact.locator('svg.lucide-mouse-pointer-click')).toBeVisible()
    await interact.click()
    await expect(exit).toHaveAttribute('aria-pressed', 'true')
    await expect(inspect).toHaveAttribute('aria-pressed', 'false')
    await exit.click()
    await shortcut.click()

    await expect(inspect).toHaveAttribute('aria-busy', 'false')
    await target.focus()
    await target.press('Enter')
    await expect(dialog.getByText('Selected element', { exact: true })).toBeVisible()
    await expect(target).toHaveText('Cut over')
    await dialog.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check the rollback plan.')
    await dialog.getByRole('button', { name: 'Post comment' }).click()
    await expect(card.getByText('Comment posted.', { exact: true })).toBeVisible()
    const saved: Snapshot = await (await request.get(origin + '/api/reviews/' + review)).json()
    const thread = saved.threads[0]
    expect(thread).toMatchObject({ body: 'Check the rollback plan.', original_target: { anchor: 'cutover' } })
    const queuePath = '/api/boards/' + board.id + '/requests'
    expect((await (await request.get(origin + queuePath)).json()).requests).toEqual([])

    await page.reload()
    await card.getByRole('button', { name: 'Thread 1: Cut over', exact: true }).click()
    await expect(preview).toHaveAttribute('inert', '')
    await expect(page.locator('.canvas-app')).not.toHaveAttribute('data-focus', 'true')
    await expect(dialog.getByRole('article', { name: 'Conversation' })).toContainText('Check the rollback plan.')
    await dialog.getByRole('button', { name: 'Thread actions' }).click()
    await page.getByRole('menuitem', { name: 'Copy reference' }).click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(review + '/' + thread?.thread)

    let enqueued = 0
    page.on('request', operation => {
      if (operation.method() === 'POST' && new URL(operation.url()).pathname === queuePath) enqueued++
    })
    await shortcut.click()
    await expect(inspect).toHaveAttribute('aria-busy', 'false')
    await target.focus()
    await target.press('Enter')
    await dialog.getByRole('textbox', { name: 'Comment', exact: true }).fill('Ask the agent to check the migration.')
    await dialog.getByRole('checkbox', { name: 'Send to agent' }).check()
    expect(enqueued).toBe(0)
    await dialog.getByRole('button', { name: 'Post and send', exact: true }).click()
    await expect(dialog.getByRole('article', { name: 'Conversation' })).toContainText('Ask the agent to check the migration.')
    await expect(page.locator('.agent-notice, .agent-thread-notice').filter({ hasText: 'Waiting for agent' })).toBeVisible()
    await expect(page.getByRole('textbox', { name: 'Request message' })).toHaveCount(0)
    const sendToAgent = dialog.getByRole('button', { name: 'Send to agent', exact: true })
    await expect(sendToAgent.locator('svg.lucide-send')).toBeVisible()
    expect(enqueued).toBe(1)
    const { requests } = await (await request.get(origin + queuePath)).json()
    expect(requests).toHaveLength(1)
    const queued = await (await request.get(origin + queuePath + '/' + requests[0].id)).json()
    const latest = await (await request.get(origin + '/api/reviews/' + review)).json() as Snapshot
    const posted = latest.threads.find(item => item.body === 'Ask the agent to check the migration.')
    expect(queued.message).toBeNull()
    expect(queued.review_thread).toEqual({ review, thread: posted?.thread })
    const pending = await request.post(origin + '/api/threads/' + review + '/' + posted?.thread + '/pending')
    expect(await pending.json()).toBe(false)
    const current = await (await request.get(origin + '/api/boards/' + board.id)).json()
    const forged = await request.post(origin + queuePath, { data: {
      attempt: randomUUID(), version: current.version, selection: [placement.id],
      review_thread: { review: randomUUID(), thread: posted?.thread },
    } })
    expect(forged.status()).toBe(400)
    await dialog.getByRole('button', { name: 'Resolve', exact: true }).click()
    await expect(dialog.getByRole('button', { name: 'Reopen' })).toBeVisible()
    await dialog.getByRole('button', { name: 'Close inbox' }).click()
    await chooseThreads(page)
    const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
    const filter = inbox.getByRole('button', { name: 'Filter by agent' })
    await filter.click()
    await expect(inbox.getByText('Check the rollback plan.')).toHaveCount(0)
    await inbox.getByRole('button', { name: /Resolved/ }).click()
    const search = inbox.getByLabel('Search threads')
    await search.fill('migration')
    const row = inbox.getByRole('button', { name: /Ask the agent/ })
    await expect(row).toContainText('Waiting for agent')
    await row.click()
    await dialog.getByRole('button', { name: 'Back to inbox' }).click()
    await expect(filter).toHaveAttribute('aria-pressed', 'true')
    await expect(search).toHaveValue('migration')
    await expect(row).toBeVisible()
    await row.click()
    await dialog.getByRole('button', { name: 'Thread actions' }).click()
    await page.getByRole('menuitem', { name: 'Delete thread' }).click()
    await page.getByRole('button', { name: 'Delete thread', exact: true }).click()
    await expect(dialog).toHaveAttribute('data-page', 'list')
    await dialog.getByRole('button', { name: 'Close inbox' }).click()
    await chooseThreads(page)
    await expect(row).toHaveCount(0)
    const unlinked = inbox.getByRole('region', { name: 'Requests without a thread' })
    await expect(unlinked.getByRole('listitem')).toHaveCount(1)
    await expect(unlinked.getByRole('button', { name: 'Open conversation' })).toHaveCount(0)

    await inbox.getByRole('button', { name: 'Close threads' }).click()
    await card.getByRole('button', { name: 'Thread 1: Cut over', exact: true }).click()
    const reply = dialog.getByRole('textbox', { name: 'Reply', exact: true })
    await reply.fill('Keep this reply as a draft.')
    await sendToAgent.click()
    await expect(page.getByRole('textbox', { name: 'Request message' })).toHaveCount(0)
    const forward = page.getByRole('button', { name: 'Send request', exact: true })
    await forward.click()
    await expect(forward).toBeHidden()
    await expect(reply).toHaveValue('Keep this reply as a draft.')
    const forwarded = (await (await request.get(origin + queuePath)).json()).requests
      .find((item: { id: string }) => item.id !== requests[0].id)
    const forwardedDetail = await (await request.get(origin + queuePath + '/' + forwarded.id)).json()
    expect(forwardedDetail.message).toBeNull()
    expect(forwardedDetail.review_thread).toEqual({ review, thread: thread?.thread })
    const final = await (await request.get(origin + '/api/reviews/' + review)).json() as Snapshot
    expect(final.threads.find(item => item.thread === thread?.thread)?.replies).toEqual([])
  })
})

test('fits a deferred placement from the canvas inbox and reveals its thread again after panning', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const html = '<!doctype html><div style="height: 1800px"></div><button id="buy" data-scena-anchor>Confirm purchase</button>'
    const published = await request.post(origin + '/api/publish', { data: { title: 'Checkout', html } })
    expect(published.ok()).toBe(true)
    const { review_id: review, revision } = await published.json() as { review_id: string, revision: string }
    const reviewApi = origin + '/api/reviews/' + review
    const thread = await request.post(reviewApi + '/threads', { headers: { origin }, data: {
      attempt: randomUUID(), revision, body: 'Give the purchase button more space.',
      target: { anchor: 'buy', label: 'Confirm purchase', quote: 'Confirm purchase', before: '', after: '', truncated: false },
    } })
    expect(thread.ok()).toBe(true)
    const boardApi = origin + '/api/boards/' + board.id
    const seed = await request.post(boardApi, { data: { version: board.version, put: [
      { id: 'start', kind: 'note', x: 0, y: 0, w: 200, h: 160, text: 'Start here' },
    ] } })
    expect(seed.ok()).toBe(true)
    await page.setViewportSize({ width: 1280, height: 850 })
    await page.goto(origin + '/boards/' + board.id)
    await expect(page.getByText('Start here', { exact: true })).toBeInViewport()
    const { version } = await seed.json()
    const placement: CanvasObject = { id: 'checkout', kind: 'artifact', review, x: 5000, y: 200, w: 720, h: 500 }
    expect((await request.post(boardApi, { data: { version, put: [placement] } })).ok()).toBe(true)
    const card = page.locator('[data-object="checkout"]')
    await expect(card).not.toBeInViewport()

    await chooseThreads(page)
    const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
    const row = inbox.getByRole('button', { name: /Checkout.*Give the purchase button more space/ })
    await expect(row).toBeVisible()
    await expect(card.locator('iframe')).toHaveCount(0)
    await row.click()
    const conversation = page.locator('.canvas-review-overlay dialog')
    await expect(conversation.getByRole('article', { name: 'Conversation' })).toContainText('Give the purchase button more space.')
    await expect(card).toBeInViewport({ ratio: 1 })
    await expect(card.locator('iframe')).toHaveAttribute('inert', '')
    const outline = card.locator('[data-scena-attachment-outline]').first()
    await expect(outline).toBeInViewport()
    await expect(card.getByRole('button', { name: 'Thread 1: Confirm purchase', exact: true })).toBeInViewport()
    const target = card.frameLocator('iframe').getByRole('button', { name: 'Confirm purchase' })
    await expect.poll(() => target.evaluate(() => window.scrollY)).toBeGreaterThan(1000)

    await target.evaluate(() => window.scrollTo(0, 0))
    await page.mouse.move(20, 310)
    await page.mouse.wheel(-1500, 0)
    await expect(card).not.toBeInViewport()
    await conversation.getByRole('button', { name: 'Show on artifact' }).press('Enter')
    await expect(card).toBeInViewport({ ratio: 1 })
    await expect(outline).toBeInViewport()
    await expect.poll(() => target.evaluate(() => window.scrollY)).toBeGreaterThan(1000)

    await conversation.getByRole('textbox', { name: 'Reply' }).fill('Checked at the new position.')
    await conversation.getByRole('button', { name: 'Post reply' }).click()
    await expect(conversation.getByRole('article')).toContainText('Checked at the new position.')
    expect((await (await request.get(boardApi + '/requests')).json()).requests).toEqual([])
    await expect(outline).toBeInViewport()
    const updated = await request.post(origin + '/api/publish', { data: {
      title: 'Checkout', review, html: html.replace('id="buy"', 'id="refund"').replace('Confirm purchase', 'Request refund'),
    } })
    expect(updated.ok()).toBe(true)
    await expect(conversation.getByText('Target removed', { exact: true })).toBeVisible()
    await expect(conversation.getByRole('article')).toContainText('Checked at the new position.')
    await expect(card.getByRole('button', { name: /^Thread 1:/ })).toHaveCount(0)
    await expect(outline).toHaveCount(0)
  })
})

test.describe('touch review on a canvas card', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('uses the shared comment and reply drawer at full screen scale', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const published = await request.post(origin + '/api/publish', { data: {
        title: 'Mobile checkout', html: '<!doctype html><button id="pay" data-scena-anchor>Pay</button>',
      } })
      expect(published.ok()).toBe(true)
      const { review_id: review } = await published.json() as { review_id: string }
      const placement: CanvasObject = { id: 'checkout', kind: 'artifact', review, x: 0, y: 0, w: 480, h: 540 }
      expect((await request.post(origin + '/api/boards/' + board.id, {
        data: { version: board.version, put: [placement] },
      })).ok()).toBe(true)
      await page.goto(origin + '/boards/' + board.id)
      const card = page.locator('[data-object="checkout"]')
      await card.getByRole('button', { name: 'Comment on artifact' }).tap()
      const inspect = card.getByRole('button', { name: 'Select element', exact: true })
      await expect(inspect).toHaveAttribute('aria-busy', 'false')
      await card.frameLocator('iframe').getByRole('button', { name: 'Pay', exact: true }).press('Enter')
      const drawer = page.getByRole('dialog', { name: 'Comment', exact: true })
      await expect(drawer).toHaveCSS('width', '390px')
      await expect(drawer).toHaveAttribute('data-size', 'medium')
      const comment = drawer.getByRole('textbox', { name: 'Comment' })
      await expect(comment).not.toBeFocused()
      await comment.fill('Check the mobile checkout.')
      await drawer.getByRole('button', { name: 'Post comment' }).tap()
      await expect(drawer).toHaveCount(0)
      await card.getByRole('button', { name: 'Exit preview' }).tap()
      await card.getByRole('button', { name: 'Thread 1: Pay', exact: true }).tap()
      const conversation = page.getByRole('dialog', { name: 'Thread #1: Pay', exact: true })
      const cardBox = await card.boundingBox()
      const drawerBox = await conversation.boundingBox()
      if (!cardBox || !drawerBox) throw Error('Missing artifact or conversation drawer')
      expect(cardBox.y).toBeLessThan(drawerBox.y)
      const reply = conversation.getByRole('textbox', { name: 'Reply' })
      await reply.fill('The form fits the phone screen.')
      await conversation.getByRole('button', { name: 'Post reply' }).tap()
      await expect(conversation.getByRole('article')).toContainText('The form fits the phone screen.')
      await expect(card.locator('iframe')).toHaveAttribute('inert', '')
      const locate = conversation.getByRole('button', { name: 'Show on artifact' })
      await expect(locate).toHaveCSS('min-height', '44px')
      await locate.tap()
      await expect(conversation).toHaveCount(0)
      await page.getByRole('button', { name: 'Back to thread' }).tap()
      await expect(conversation).toBeVisible()
    })
  })
})

test.describe('canvas comments on a tablet', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 744, height: 995 } })

  test('shows inbox rows and the original comment above the reply field', async ({ page, request }) => {
    await withBoard(request, async (origin, board) => {
      const thread: CanvasObject = { id: 'discussion', kind: 'thread', x: 120, y: 120, w: 24, h: 24,
        messages: [{ name: 'Reviewer', text: 'Check the tablet layout.' }] }
      const api = origin + '/api/boards/' + board.id
      expect((await request.post(api, { data: { version: board.version, put: [thread] } })).ok()).toBe(true)
      await page.goto(origin + '/boards/' + board.id)

      await page.getByRole('button', { name: 'Thread 1', exact: true }).tap()
      const discussion = page.getByRole('complementary', { name: 'Canvas thread #1' })
      // Simulate a browser resolving the shared flex shorthand to a definite zero basis.
      await page.route('**/tablet-flex.css', route => route.fulfill({
        contentType: 'text/css', body: '.inbox-content { flex-basis: 0px }',
      }))
      await page.addStyleTag({ url: origin + '/tablet-flex.css' })
      const comment = discussion.getByText('Check the tablet layout.')
      await expect(comment).toBeInViewport({ ratio: 1 })
      await expect(discussion.getByRole('textbox', { name: 'Reply' })).toBeInViewport({ ratio: 1 })
      await discussion.getByRole('button', { name: 'Close thread' }).tap()

      await chooseThreads(page)
      const inbox = page.getByRole('complementary', { name: 'Canvas inbox' })
      await expect(inbox.getByRole('searchbox', { name: 'Search threads' })).toBeInViewport({ ratio: 1 })
      const row = inbox.getByRole('button', { name: 'Check the tablet layout.' })
      await expect(row).toBeInViewport({ ratio: 1 })
      await row.tap()
      await expect(comment).toBeInViewport({ ratio: 1 })
    })
  })
})

test('keeps a canvas conversation in place when resolving and reopening', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const thread: CanvasObject = { id: 'discussion', kind: 'thread', x: 120, y: 120, w: 24, h: 24,
      messages: [{ name: 'Reviewer', text: 'Check the handoff.' }] }
    const api = origin + '/api/boards/' + board.id
    expect((await request.post(api, { data: { version: board.version, put: [thread] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    await page.getByRole('button', { name: 'Thread 1', exact: true }).click()
    const discussion = page.getByRole('complementary', { name: 'Canvas thread #1' })
    const conversation = discussion.getByRole('article', { name: 'Conversation' })
    const status = discussion.getByRole('status')
    await expect(discussion.getByRole('heading', { name: 'Thread #1' })).toBeVisible()
    await expect(status).toHaveCount(0)
    await expect(conversation.getByText('Reviewer', { exact: true })).toHaveCount(1)
    const messageBefore = await conversation.boundingBox()
    expect(messageBefore).not.toBeNull()
    await expect(discussion.getByRole('button', { name: 'Thread actions' })).toHaveCSS('min-height', '44px')
    await expect(discussion.getByRole('button', { name: 'Send to agent' })).toHaveCount(0)

    await discussion.getByRole('button', { name: 'Resolve', exact: true }).click()
    await expect(status).toHaveText('Resolved')
    await expect.poll(() => conversation.boundingBox()).toEqual(messageBefore)

    await discussion.getByRole('button', { name: 'Reopen', exact: true }).click()
    await expect(status).toHaveCount(0)
    await expect.poll(() => conversation.boundingBox()).toEqual(messageBefore)
  })
})

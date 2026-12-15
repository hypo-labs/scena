import { expect, test } from '@playwright/test'
import type { CanvasObject } from '../src/canvas/model'
import type { Snapshot } from '../src/review/use-review'
import { withBoard } from './canvas-fixture'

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
    await expect(artifact.getByRole('button', { name: 'Comment', exact: true })).toHaveAttribute('aria-pressed', 'true')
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
    const inspect = card.getByRole('button', { name: 'Comment', exact: true })
    const preview = card.locator('iframe')
    const target = preview.contentFrame().getByRole('button', { name: 'Cut over', exact: true })
    const exit = card.getByRole('button', { name: 'Exit preview' })
    await expect(shortcut).toBeEnabled()
    await expect(preview).toHaveAttribute('inert', '')
    await shortcut.click()
    await expect(inspect).toHaveAttribute('aria-pressed', 'true')
    await exit.click()
    await expect(preview).toHaveAttribute('inert', '')
    await card.getByRole('button', { name: 'Interact with preview' }).click()
    await expect(inspect).toHaveAttribute('aria-pressed', 'false')
    await exit.click()
    await shortcut.click()

    await expect(inspect).toHaveAttribute('aria-busy', 'false')
    await target.focus()
    await target.press('Enter')
    await expect(card.getByText('Selected element', { exact: true })).toBeVisible()
    await expect(target).toHaveText('Cut over')
    await card.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check the rollback plan.')
    await card.getByRole('button', { name: 'Post comment' }).click()
    await expect(card.getByText('Comment posted.', { exact: true })).toBeVisible()
    const saved: Snapshot = await (await request.get(origin + '/api/reviews/' + review)).json()
    const thread = saved.threads[0]
    expect(thread).toMatchObject({ body: 'Check the rollback plan.', original_target: { anchor: 'cutover' } })

    await page.reload()
    await card.getByRole('button', { name: 'Interact with preview' }).click()
    await card.getByRole('button', { name: 'Thread 1: Cut over', exact: true }).click()
    await expect(card.getByRole('article', { name: 'Conversation' })).toContainText('Check the rollback plan.')
    await card.getByRole('button', { name: 'Thread actions' }).click()
    await page.getByRole('menuitem', { name: 'Copy reference' }).click()
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(review + '/' + thread?.thread)

    const queuePath = '/api/boards/' + board.id + '/requests'
    let enqueued = 0
    page.on('request', operation => {
      if (operation.method() === 'POST' && new URL(operation.url()).pathname === queuePath) enqueued++
    })
    await shortcut.click()
    await expect(inspect).toHaveAttribute('aria-busy', 'false')
    await target.focus()
    await target.press('Enter')
    await card.getByRole('textbox', { name: 'Comment', exact: true }).fill('Ask the agent to check the migration.')
    await card.getByRole('checkbox', { name: 'Send to agent' }).check()
    await card.getByRole('button', { name: 'Post comment' }).click()
    const handoff = page.getByRole('region', { name: 'Send to agent' })
    await expect(handoff).toBeVisible()
    await expect(page.locator('dialog:modal')).toHaveCount(0)
    const field = handoff.getByRole('textbox', { name: 'Request message' })
    await expect(field).toBeFocused()
    await expect(field).toHaveValue('Ask the agent to check the migration.')
    await field.fill('Check the rollback step.')
    expect(enqueued).toBe(0)
    await handoff.getByRole('button', { name: 'Send request' }).click()
    await expect(handoff).toBeHidden()
    await expect(page.getByText('Request queued', { exact: true })).toBeVisible()
    await expect(card.getByRole('button', { name: 'Send to agent', exact: true })).toBeFocused()
    expect(enqueued).toBe(1)
    const { requests } = await (await request.get(origin + queuePath)).json()
    const queued = await (await request.get(origin + queuePath + '/' + requests[0].id)).json()
    const latest = await (await request.get(origin + '/api/reviews/' + review)).json() as Snapshot
    const posted = latest.threads.find(item => item.body === 'Ask the agent to check the migration.')
    expect(queued.message).toBe('Review thread ' + review + '/' + posted?.thread + '\nCheck the rollback step.')
  })
})

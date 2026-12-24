import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'
import type { Board, CanvasObject } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

async function enterChild(page: Page, request: APIRequestContext, origin: string, parent: Board, object: CanvasObject) {
  const api = origin + '/api/boards'
  const result = await request.post(api, { data: { title: 'Child', objects: [object] } })
  expect(result.ok()).toBe(true)
  const { id } = await result.json() as { id: string }
  const placement = { id: 'card', kind: 'canvas', board: id, x: 0, y: 0, w: 420, h: 300 }
  expect((await request.post(api + '/' + parent.id, { data: {
    version: parent.version, put: [placement],
  } })).ok()).toBe(true)
  await page.goto(origin + '/boards/' + parent.id)
  await page.getByRole('button', { name: 'Open canvas' }).click()
  await expect(page.locator('.canvas-header h1')).toHaveText('Child')
  return id
}

async function backDuringWrite(page: Page, endpoint: string, button: string, reject: boolean) {
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route(endpoint, async route => {
    if (route.request().method() !== 'POST') return route.continue()
    await held
    return reject ? route.fulfill({ status: 503 }) : route.continue()
  })
  try {
    const started = page.waitForRequest(request => request.url() === endpoint && request.method() === 'POST')
    await page.getByRole('button', { name: button, exact: true }).click()
    await started
    await page.goBack()
    await expect(page.getByText('Saving before opening canvas…')).toBeVisible()
    await expect(page.locator('.canvas-header h1')).toHaveText('Child')
  } finally { release() }
}

test('preserves view changes made while waiting for native Back', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const child = await enterChild(page, request, origin, parent,
      { id: 'note', kind: 'note', text: 'Label', x: 0, y: 0, w: 180, h: 120 })
    const title = page.getByRole('heading', { name: 'Child' })
    const controls = page.getByRole('group', { name: 'View controls' })
    const note = page.locator('[data-kind="note"]')
    await note.click()
    await expect(controls).toContainText('100%')
    const endpoint = origin + '/api/boards/' + child
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    await page.route(endpoint, async route => {
      if (route.request().method() === 'POST') await held
      await route.continue()
    })
    try {
      const write = page.waitForRequest(req => req.url() === endpoint && req.method() === 'POST')
      await page.keyboard.press('ArrowRight')
      await write
      await page.goBack()
      await expect(title).toBeVisible()
      await expect(page.getByText('Saving before opening canvas…')).toBeVisible()
      await page.keyboard.press('=')
      await expect(controls).toContainText('125%')
    } finally { release() }
    await expect(page.getByRole('heading', { name: parent.title })).toBeVisible()
    await page.goForward()
    await expect(title).toBeVisible()
    await expect(controls).toContainText('125%')
    await expect(note).toHaveAttribute('data-selected', 'true')
  })
})

for (const reject of [false, true]) {
  test(`browser Back ${reject ? 'keeps a failed' : 'waits for an accepted'} embedded HTML reply`, async ({ page, request }) => {
    await withBoard(request, async (origin, parent) => {
      const published = await request.post(origin + '/api/publish', { data: {
        title: 'Details', html: '<!doctype html><button id="buy" data-scena-anchor>Buy</button>',
      } })
      const { review_id: review, revision } = await published.json()
      const api = origin + '/api/reviews/' + review
      const posted = await request.post(api + '/threads', { headers: { origin }, data: {
        attempt: randomUUID(), revision, body: 'Check spacing.',
        target: { anchor: 'buy', label: 'Buy', quote: 'Buy', before: '', after: '', truncated: false },
      } })
      expect(posted.ok()).toBe(true)
      const { thread } = await posted.json()
      const child = await enterChild(page, request, origin, parent,
        { id: 'html', kind: 'artifact', review, x: 0, y: 0, w: 700, h: 500 })
      await page.getByRole('button', { name: 'Thread 1: Buy', exact: true }).click()
      const reply = page.getByRole('textbox', { name: 'Reply', exact: true })
      await reply.fill('Added some space.')
      await backDuringWrite(page, api + '/threads/' + thread + '/replies', 'Post reply', reject)
      if (reject) {
        await expect(page).toHaveURL(origin + '/boards/' + child)
        await expect(reply).toHaveValue('Added some space.')
        await expect(page.getByRole('button', { name: 'Retry reply' })).toBeVisible()
      } else {
        await expect(page.locator('.canvas-header h1')).toHaveText(parent.title)
        const snapshot = await (await request.get(api)).json()
        expect(snapshot.threads[0].replies).toMatchObject([{ body: 'Added some space.' }])
      }
    })
  })
}

test('browser Back preserves Retry request when the agent request fails', async ({ page, request }) => {
  await withBoard(request, async (origin, parent) => {
    const child = await enterChild(page, request, origin, parent,
      { id: 'note', kind: 'note', text: 'Layout', x: 0, y: 0, w: 180, h: 120 })
    await page.locator('[data-kind="note"]').click()
    await page.getByRole('button', { name: 'Comment on selection' }).click()
    const comment = page.getByRole('textbox', { name: 'Comment', exact: true })
    await comment.fill('Adjust the margins.')
    await page.getByRole('checkbox', { name: 'Send to agent' }).check()
    await backDuringWrite(page, origin + '/api/boards/' + child + '/requests', 'Post and send', true)
    await expect(page).toHaveURL(origin + '/boards/' + child)
    await expect(page.getByRole('button', { name: 'Retry request' })).toBeVisible()
    await expect(comment).toHaveValue('Adjust the margins.')
  })
})

for (const stage of ['comment', 'context', 'rejected context']) {
  test(`browser Back during HTML handoff waits for ${stage}`, async ({ page, request }) => {
    await withBoard(request, async (origin, parent) => {
      const published = await request.post(origin + '/api/publish', { data: {
        title: 'Layout', html: '<!doctype html><button id="save" data-scena-anchor>Save</button>',
      } })
      const { review_id: review } = await published.json()
      const child = await enterChild(page, request, origin, parent,
        { id: 'html', kind: 'artifact', review, x: 0, y: 0, w: 540, h: 380 })
      const card = page.locator('[data-object="html"]')
      await card.getByRole('button', { name: 'Comment on artifact' }).click()
      await expect(card.getByRole('button', { name: 'Select element', exact: true })).toHaveAttribute('aria-busy', 'false')
      const save = card.locator('iframe').contentFrame().getByRole('button', { name: 'Save' })
      await save.focus()
      await save.press('Enter')
      const dialog = page.locator('.canvas-review-overlay dialog')
      await dialog.getByRole('textbox', { name: 'Comment', exact: true }).fill('Check the button')
      await dialog.getByRole('checkbox', { name: 'Send to agent' }).check()
      const api = origin + '/api/reviews/' + review
      const queue = origin + '/api/boards/' + child + '/requests'
      const reject = stage === 'rejected context'
      await backDuringWrite(page, stage === 'comment' ? api + '/threads' : queue + '/context', 'Post and send', reject)
      if (reject) {
        await expect(page).toHaveURL(origin + '/boards/' + child)
        await expect(dialog.getByRole('button', { name: 'Check again' })).toBeVisible()
      } else {
        await expect(page.locator('.canvas-header h1')).toHaveText(parent.title)
      }
      const { threads } = await (await request.get(api)).json()
      expect(threads).toMatchObject([{ body: 'Check the button' }])
      const { requests } = await (await request.get(queue)).json()
      expect(requests).toMatchObject(reject ? [] : [{ review_thread: { review, thread: threads[0].thread } }])
    })
  })
}

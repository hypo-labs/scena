import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Board, CanvasObject } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

function thread(id: string, x: number, y: number, anchor?: string): CanvasObject {
  return { id, kind: 'thread', x, y, w: 24, h: 24, anchor,
    messages: [{ id: id + '-root', name: 'Reviewer', text: 'Check this position.' }] }
}

async function pinCenter(pin: Locator) {
  const box = await pin.boundingBox()
  if (!box) throw Error('Comment pin is hidden')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function drag(page: Page, pin: Locator, dx: number, dy: number) {
  const start = await pinCenter(pin)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(start.x + dx, start.y + dy, { steps: 5 })
  await page.mouse.up()
}

test('moves canvas pins at zoom and keeps an attached pin with its note and replies', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const note = { id: 'note', kind: 'note', x: 100, y: 80, w: 280, h: 200, text: 'Attached note' }
    const attached = { ...thread('attached', 40, 56, note.id), revision: 'a'.repeat(64) }
    const free = thread('free', 450, 205)
    const seeded = await request.post(api, { data: { version: board.version, put: [note, attached, free] } })
    expect(seeded.ok()).toBe(true)
    async function read(): Promise<Board> { return (await request.get(api)).json() }
    async function savedPin(id: string) { return (await read()).objects.find(object => object.id === id) }

    await page.setViewportSize({ width: 1280, height: 850 })
    await page.goto(origin + '/boards/' + board.id)
    const pin = page.getByRole('button', { name: 'Thread 1', exact: true })
    const discussion = page.getByRole('complementary', { name: 'Canvas thread #1' })
    await pin.click()
    await expect(discussion).toBeVisible()
    await discussion.getByRole('button', { name: 'Close thread' }).click()
    await pin.press('Enter')
    await expect(discussion).toBeVisible()
    await discussion.getByRole('button', { name: 'Close thread' }).click()
    await page.getByRole('button', { name: 'Zoom in' }).click()
    await expect(page.getByText('125%', { exact: true })).toBeVisible()

    const reply = { id: 'reply', name: 'Collaborator', text: 'Reply added during the move.' }
    let staleMove = 0
    await page.route(api, async route => {
      if (route.request().method() !== 'POST' || staleMove) return route.continue()
      const { version } = await read()
      const posted = await request.post(api, { data: { version, put: [{ ...attached, messages: [...attached.messages!, reply] }] } })
      expect(posted.ok()).toBe(true)
      const response = await route.fetch()
      staleMove = response.status()
      await route.fulfill({ response })
    })

    await drag(page, pin, 75, 50)
    await expect(discussion).toBeHidden()
    await expect.poll(() => savedPin(attached.id)).toMatchObject({
      x: 100, y: 96, anchor: note.id, revision: attached.revision, messages: [...attached.messages!, reply],
    })
    expect(staleMove).toBe(409)
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(() => savedPin(attached.id)).toMatchObject({
      x: attached.x, y: attached.y, messages: [...attached.messages!, reply],
    })
    await page.getByRole('button', { name: 'Redo', exact: true }).click()
    await expect.poll(() => savedPin(attached.id)).toMatchObject({
      x: 100, y: 96, messages: [...attached.messages!, reply],
    })

    await pin.click()
    await expect(discussion).toBeVisible()
    const center = await pinCenter(pin)
    await page.mouse.move(center.x, center.y)
    await page.mouse.down()
    await page.mouse.move(center.x + 300, center.y - 200, { steps: 5 })
    await expect(discussion).toBeVisible()
    await page.mouse.up()
    await discussion.getByRole('button', { name: 'Close thread' }).click()
    await expect.poll(() => savedPin(attached.id)).toMatchObject({ x: note.w, y: 0, anchor: note.id })
    const freePin = page.getByRole('button', { name: 'Thread 2', exact: true })
    await drag(page, freePin, -125, 25)
    await expect.poll(() => savedPin(free.id)).toMatchObject({ x: 350, y: 225 })
    expect((await savedPin(free.id))?.anchor).toBeUndefined()
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(() => savedPin(free.id)).toMatchObject({ x: free.x, y: free.y })
    await page.getByRole('button', { name: 'Redo', exact: true }).click()
    await expect.poll(() => savedPin(free.id)).toMatchObject({ x: 350, y: 225 })

    const version = (await read()).version
    const updated = await request.post(api, { data: { version, put: [{ ...note, x: note.x + 60, y: note.y + 30 }] } })
    expect(updated.ok()).toBe(true)
    await page.reload()
    await expect(pin).toHaveCSS('left', '440px')
    await expect(pin).toHaveCSS('top', '110px')
    await expect(freePin).toHaveCSS('left', '350px')
    await pin.click()
    await expect(discussion.getByRole('article', { name: 'Conversation' })).toContainText(reply.text)
  })
})

test.describe('touch canvas pins', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })

  test('moves a pin with a finger and opens it with a tap', async ({ page, request, context }) => {
    await withBoard(request, async (origin, board) => {
      const api = origin + '/api/boards/' + board.id
      const free = thread('free', 150, 140)
      const seeded = await request.post(api, { data: { version: board.version, put: [free] } })
      expect(seeded.ok()).toBe(true)
      await page.goto(origin + '/boards/' + board.id)
      const pin = page.getByRole('button', { name: 'Thread 1', exact: true })
      const discussion = page.getByRole('complementary', { name: 'Canvas thread #1' })
      await expect(pin).toBeInViewport()

      const session = await context.newCDPSession(page)
      const start = await pinCenter(pin)
      const end = { x: start.x + 48, y: start.y - 68 }
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] })
      await expect(pin).toHaveCSS('left', '198px')
      await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] })
      await expect(pin).toHaveCSS('left', '150px')
      await expect(discussion).toBeHidden()

      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
      await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [end] })
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(discussion).toBeHidden()
      await expect.poll(async () => {
        const state = await (await request.get(api)).json() as Board
        return state.objects[0]
      }).toMatchObject({ x: 198, y: 72 })

      await pin.tap()
      await expect(discussion.getByRole('article', { name: 'Conversation' })).toContainText('Check this position.')
    })
  })
})

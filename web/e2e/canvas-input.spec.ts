import { expect, test } from '@playwright/test'
import type { CDPSession, Locator, Page } from '@playwright/test'
import type { Board, CanvasObject, Point } from '../src/canvas/model'
import { withBoard } from './canvas-fixture'

const note: CanvasObject = { id: 'note', kind: 'note', x: 100, y: 100, w: 160, h: 100, text: 'Planning' }
const other: CanvasObject = { ...note, id: 'other', x: 450, text: 'Delivery' }

test.use({ hasTouch: true, isMobile: true, viewport: { width: 1024, height: 768 } })

async function center(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox()
  if (!box) throw Error('Canvas object is hidden')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

function touch(session: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...points: (Point & { id?: number })[]) {
  return session.send('Input.dispatchTouchEvent', { type, touchPoints: points })
}

function pen(session: CDPSession, type: 'mousePressed' | 'mouseMoved' | 'mouseReleased', point: Point) {
  return session.send('Input.dispatchMouseEvent', {
    type, ...point, pointerType: 'pen', button: type === 'mouseMoved' ? 'none' : 'left',
    buttons: type === 'mouseReleased' ? 0 : 1, force: type === 'mouseReleased' ? 0 : 0.6, clickCount: 1,
  })
}

function camera(page: Page) {
  return page.locator('.canvas-world').evaluate(element => {
    const matrix = new DOMMatrix(getComputedStyle(element).transform)
    return { x: matrix.e, y: matrix.f, zoom: matrix.a }
  })
}

test('pans blank space in Select and keeps object drags, taps, and mouse marquee', async ({ page, request, context }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const seeded = await request.post(api, { data: { version: board.version, put: [note] } })
    expect(seeded.ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const card = page.locator('article[data-object="note"]')
    await expect(card).toBeVisible()
    const cardCenter = await center(card)
    const before = await camera(page)
    await page.mouse.move(cardCenter.x - 110, cardCenter.y - 80)
    await page.mouse.down()
    await page.mouse.move(cardCenter.x - 35, cardCenter.y - 20)
    await page.mouse.up()
    await expect(card).toHaveAttribute('data-selected', 'true')
    expect(await camera(page)).toEqual(before)

    const session = await context.newCDPSession(page)
    const blank = { x: 200, y: 210 }
    await touch(session, 'touchStart', blank)
    await touch(session, 'touchMove', { x: blank.x + 60, y: blank.y + 35 })
    await touch(session, 'touchEnd')
    await expect.poll(() => camera(page)).toEqual({ x: before.x + 60, y: before.y + 35, zoom: before.zoom })
    await expect(card).toHaveAttribute('data-selected', 'true')

    const start = await center(card)
    await touch(session, 'touchStart', start)
    await touch(session, 'touchMove', { x: start.x + 50, y: start.y + 30 })
    await touch(session, 'touchEnd')
    await expect.poll(async () => {
      const state = await (await request.get(api)).json() as Board
      return state.objects[0]
    }).toMatchObject({ x: note.x + 50, y: note.y + 30 })

    const afterPan = await camera(page)
    await touch(session, 'touchStart', blank)
    await touch(session, 'touchMove', { x: blank.x + 5, y: blank.y + 3 })
    await touch(session, 'touchEnd')
    await expect(card).not.toHaveAttribute('data-selected')
    expect(await camera(page)).toEqual(afterPan)

    const text = { x: blank.x + 90, y: blank.y }
    await page.touchscreen.tap(text.x, text.y)
    await page.touchscreen.tap(text.x + 6, text.y)
    await expect(page.getByRole('textbox', { name: 'Edit text' })).toBeVisible()
  })
})

test('uses fingers for navigation and keeps pen strokes with a resting palm', async ({ page, request, context }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const pin: CanvasObject = { id: 'pin', kind: 'thread', x: 400, y: 150, w: 24, h: 24,
      messages: [{ id: 'pin-root', name: 'Reviewer', text: 'Check planning.' }] }
    const seeded = await request.post(api, { data: { version: board.version, put: [note, pin] } })
    expect(seeded.ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const card = page.locator('article[data-object="note"]')
    await expect(card).toBeVisible()
    await page.getByRole('button', { name: 'Pan with finger' }).click()
    await page.touchscreen.tap(180, 180)
    await page.touchscreen.tap(180, 180)
    await expect(page.getByRole('textbox', { name: 'Edit text' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Freehand' }).click()

    const session = await context.newCDPSession(page)
    const before = await camera(page)
    const start = await center(card)
    await touch(session, 'touchStart', start)
    await touch(session, 'touchMove', { x: start.x + 45, y: start.y + 30 })
    await touch(session, 'touchEnd')
    await expect.poll(() => camera(page)).toEqual({ x: before.x + 45, y: before.y + 30, zoom: before.zoom })
    const afterPan = await camera(page)

    const palm = { x: 230, y: 445, id: 1 }
    const finger = { x: 305, y: 475, id: 2 }
    const ink = { x: 205, y: 235 }
    await pen(session, 'mousePressed', ink)
    await touch(session, 'touchStart', palm)
    await touch(session, 'touchStart', palm, finger)
    await touch(session, 'touchMove', { ...palm, x: 205 }, { ...finger, x: 345 })
    await pen(session, 'mouseMoved', { x: ink.x + 65, y: ink.y + 45 })
    await pen(session, 'mouseReleased', { x: ink.x + 65, y: ink.y + 45 })
    await pen(session, 'mousePressed', { x: ink.x, y: ink.y + 80 })
    await pen(session, 'mouseMoved', { x: ink.x + 65, y: ink.y + 125 })
    await pen(session, 'mouseReleased', { x: ink.x + 65, y: ink.y + 125 })
    await touch(session, 'touchCancel')

    const remaining = { x: 315, y: 445 }
    await touch(session, 'touchStart', remaining)
    await pen(session, 'mousePressed', { x: ink.x + 90, y: ink.y })
    await pen(session, 'mouseMoved', { x: ink.x + 145, y: ink.y + 45 })
    await pen(session, 'mouseReleased', { x: ink.x + 145, y: ink.y + 45 })
    await touch(session, 'touchEnd')
    await expect.poll(async () => {
      const state = await (await request.get(api)).json() as Board
      return state.objects.map(object => object.kind).sort()
    }).toEqual(['draw', 'draw', 'draw', 'note', 'thread'])
    expect(await camera(page)).toEqual(afterPan)

    await page.getByRole('button', { name: 'Thread 1', exact: true }).tap()
    await expect(page.getByRole('complementary', { name: 'Canvas thread #1' })).toContainText('Check planning.')
  })
})

test('keeps a pending connector during a pinch and ignores a third finger', async ({ page, request, context }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const seeded = await request.post(api, { data: { version: board.version, put: [note, other] } })
    expect(seeded.ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const first = page.locator('article[data-object="note"]')
    const second = page.locator('article[data-object="other"]')
    await expect(first).toBeVisible()
    await page.getByRole('button', { name: 'Connect objects' }).click()
    await first.tap()
    const prompt = page.getByText('Choose an object to connect')
    await expect(prompt).toBeVisible()

    const session = await context.newCDPSession(page)
    const before = await camera(page)
    const onObject = { ...await center(second), id: 1 }
    const blank = { x: onObject.x - 180, y: onObject.y - 70, id: 2 }
    await touch(session, 'touchStart', onObject)
    await touch(session, 'touchStart', onObject, blank)
    const spread = [{ ...onObject, x: onObject.x + 22 }, { ...blank, x: blank.x - 22 }]
    await touch(session, 'touchMove', ...spread)
    await expect.poll(async () => (await camera(page)).zoom).toBeGreaterThan(before.zoom)

    const atPinch = await camera(page)
    const third = { x: 360, y: 525, id: 3 }
    await touch(session, 'touchStart', ...spread, third)
    await touch(session, 'touchMove', ...spread, { ...third, x: third.x - 45 })
    expect(await camera(page)).toEqual(atPinch)
    await touch(session, 'touchCancel')
    await expect(prompt).toBeVisible()
    const unchanged = await (await request.get(api)).json() as Board
    expect(unchanged.objects.map(object => object.id).sort()).toEqual(['note', 'other'])

    await second.tap()
    await expect.poll(async () => {
      const state = await (await request.get(api)).json() as Board
      return state.objects.find(object => object.kind === 'connection')
    }).toMatchObject({ from: 'note', to: 'other' })
  })
})

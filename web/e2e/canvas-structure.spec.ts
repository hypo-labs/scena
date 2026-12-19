import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import type { Board, CanvasObject } from '../src/canvas/model'
import { chooseTool, withBoard } from './canvas-fixture'

async function bounds(locator: Locator) {
  await expect(locator).toBeVisible()
  const box = await locator.boundingBox()
  if (!box) throw new Error('Canvas object has no bounds')
  return box
}

async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 12 })
  await page.mouse.up()
}

test('creates a named frame around a group and keeps its children through editing and undo', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    const shape: CanvasObject = { id: 'shape-a', kind: 'rect', x: 30, y: 30, w: 84, h: 74 }
    const second: CanvasObject = { ...shape, id: 'shape-b', kind: 'ellipse', x: 190 }
    expect((await request.post(api, { data: { version: initial.version, put: [shape, second] } })).ok()).toBe(true)
    const snapshot = async () => (await (await request.get(api)).json() as Board).objects
    await page.setViewportSize({ width: 1280, height: 780 })
    await page.goto(origin + '/boards/' + initial.id)
    const item = page.locator('[data-object="shape-a"][data-kind="rect"]')
    const other = page.locator('[data-object="shape-b"][data-kind="ellipse"]')
    const a = await bounds(item)
    const b = await bounds(other)
    await item.click()
    await other.click({ modifiers: ['Shift'] })
    await page.getByRole('button', { name: 'More selection actions' }).click()
    await page.getByRole('button', { name: 'Group', exact: true }).click()
    await expect.poll(async () => (await snapshot()).filter(object => object.group).length).toBe(2)
    const groupId = (await snapshot()).find(object => object.id === shape.id)?.group
    expect(groupId).toBeTruthy()

    await chooseTool(page, 'Frame')
    await drag(page, a.x - 75, a.y - 90, b.x + b.width - a.x + 195, a.height + 160)
    const frame = page.locator('[data-kind="frame"][data-object]')
    await expect(frame).toHaveCount(1)
    const frameId = await frame.getAttribute('data-object')
    await expect.poll(async () => (await snapshot()).filter(object => object.frame === frameId).map(object => object.group))
      .toEqual([groupId, groupId])

    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await frame.getByRole('button', { name: 'Rename frame Frame' }).dblclick()
    const name = page.getByRole('textbox', { name: 'Frame name' })
    await name.fill('Design review')
    await name.press('Enter')
    await expect.poll(async () => (await snapshot()).find(object => object.id === frameId)?.text).toBe('Design review')

    const area = await bounds(frame)
    await page.mouse.dblclick(area.x + 40, area.y + 32)
    const editor = page.getByRole('textbox', { name: 'Edit text' })
    await editor.fill('Open questions')
    await editor.press('Control+Enter')
    await expect.poll(async () => (await snapshot()).find(object => object.kind === 'text')).toMatchObject({ frame: frameId, text: 'Open questions' })

    const previous = await snapshot()
    const previousFrame = previous.find(object => object.id === frameId)!
    const previousItem = previous.find(object => object.id === shape.id)!
    const beforeMove = await bounds(item)
    const label = await bounds(frame.getByRole('button', { name: 'Rename frame Design review' }))
    await drag(page, label.x + 25, label.y + 12, 66, 38)
    await expect.poll(async () => (await snapshot()).find(object => object.id === frameId)?.x).toBeGreaterThan(previousFrame.x)
    expect((await snapshot()).find(object => object.id === shape.id)).toEqual(previousItem)
    expect((await bounds(item)).x - beforeMove.x).toBeCloseTo(66, 0)

    await page.getByRole('button', { name: 'More selection actions' }).click()
    await page.getByRole('button', { name: 'Duplicate selection' }).click()
    await expect.poll(async () => (await snapshot()).length).toBe(8)
    const duplicate = (await snapshot()).find(object => object.kind === 'frame' && object.id !== frameId)!
    const duplicateChildren = (await snapshot()).filter(object => object.frame === duplicate.id)
    expect(duplicateChildren).toHaveLength(3)
    expect(duplicateChildren.find(object => object.kind === 'rect')?.group).not.toBe(groupId)
    await page.getByRole('button', { name: 'More selection actions' }).click()
    await page.getByRole('button', { name: 'Delete selection' }).click()
    await expect.poll(async () => (await snapshot()).length).toBe(4)
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(async () => (await snapshot()).length).toBe(8)
  })
})

test('moves a group across frames and ignores clipped marks during hit testing', async ({ page, request }) => {
  await withBoard(request, async (origin, initial) => {
    const api = origin + '/api/boards/' + initial.id
    const source: CanvasObject = { id: 'source', kind: 'frame', text: 'Source', x: 0, y: 0, w: 300, h: 260 }
    const target: CanvasObject = { ...source, id: 'target', text: 'Target', x: 420 }
    const first: CanvasObject = { id: 'first', kind: 'rect', group: 'pair', frame: 'source', x: 60, y: 55, w: 70, h: 60 }
    const second: CanvasObject = { ...first, id: 'second', kind: 'diamond', x: 155 }
    const clipped: CanvasObject = { ...first, id: 'clipped', group: undefined, x: 260, y: 160 }
    expect((await request.post(api, { data: { version: initial.version, put: [source, target, first, second, clipped] } })).ok()).toBe(true)
    const snapshot = async () => (await (await request.get(api)).json() as Board).objects
    await page.setViewportSize({ width: 1280, height: 780 })
    await page.goto(origin + '/boards/' + initial.id)
    const from = await bounds(page.locator('[data-object="source"][data-kind="frame"]'))
    const to = await bounds(page.locator('[data-object="target"][data-kind="frame"]'))
    const shape = await bounds(page.locator('[data-object="first"][data-kind="rect"]'))
    const y = from.y + from.height * .72
    const hit = (x: number) => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-object]')?.getAttribute('data-object'), { x, y })
    expect(await hit(from.x + from.width - 18)).toBe('clipped')
    expect(await hit(from.x + from.width + 18)).toBeUndefined()

    await drag(page, shape.x + shape.width / 2, shape.y + shape.height / 2, to.x - from.x, 0)
    await expect.poll(async () => (await snapshot()).filter(object => object.group === 'pair').map(object => object.frame))
      .toEqual(['target', 'target'])
    await page.getByRole('button', { name: 'More selection actions' }).click()
    await page.getByRole('button', { name: 'Ungroup', exact: true }).click()
    await expect.poll(async () => (await snapshot()).some(object => object.group === 'pair')).toBe(false)
  })
})

test('accumulates wheel events and keeps freehand ink aligned while moving its frame', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const frame: CanvasObject = { id: 'sheet', kind: 'frame', text: 'Sketch', x: -100, y: 80, w: 300, h: 200 }
    const ink: CanvasObject = { id: 'ink', kind: 'draw', frame: frame.id, x: 40, y: 50, w: 120, h: 80,
      points: [[5, 5], [30, 65], [60, 10], [110, 40]] }
    const api = origin + '/api/boards/' + board.id
    expect((await request.post(api, { data: { version: board.version, put: [frame, ink] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const surface = page.locator('.canvas-stage')
    const sheet = page.locator('[data-kind="frame"][data-object="sheet"]')
    const stroke = page.locator('[data-kind="draw"][data-object="ink"] path')
    const label = page.getByRole('button', { name: 'Rename frame Sketch' })
    const initial = await bounds(sheet)
    const title = await bounds(label)
    const path = await stroke.getAttribute('d')
    await surface.evaluate(element => {
      for (let i = 0; i < 6; i++) element.dispatchEvent(new WheelEvent('wheel', { deltaX: 10, cancelable: true }))
    })
    await expect.poll(async () => (await bounds(sheet)).x).toBeCloseTo(initial.x - 60, 0)
    await surface.evaluate(element => {
      for (let i = 0; i < 4; i++) element.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -60, clientX: 600, clientY: 350, cancelable: true,
      }))
    })
    await expect.poll(async () => (await bounds(sheet)).width).toBeCloseTo(initial.width * Math.exp(.36), 0)
    const handle = await bounds(label)
    expect(handle.height).toBeCloseTo(title.height, 0)
    const area = await bounds(sheet)
    const hitsFrame = (offset: number) => page.evaluate(({ x, y }) =>
      document.elementFromPoint(x, y)?.closest('[data-object]')?.getAttribute('data-object'),
      { x: area.x + offset, y: area.y + area.height / 2 })
    expect(await hitsFrame(2)).toBe(frame.id)
    expect(await hitsFrame(15)).toBeUndefined()
    const before = await bounds(stroke)
    await drag(page, handle.x + 16, handle.y + 12, 70, 50)
    await expect.poll(async () => (await bounds(stroke)).x).toBeCloseTo(before.x + 70, 0)
    expect((await bounds(stroke)).y).toBeCloseTo(before.y + 50, 0)
    expect(await stroke.getAttribute('d')).toBe(path)
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(async () => (await bounds(stroke)).x).toBeCloseTo(before.x, 0)
  })
})

import { expect, test } from '@playwright/test'
import type { Board, CanvasObject } from '../src/canvas/model'
import { lineEnds, lineRoute, visibleBounds } from '../src/canvas/geometry'
import { chooseTool, withBoard } from './canvas-fixture'

test('bounds cover multipoint routes, and docks respect rotation', () => {
  const shape: CanvasObject = { id: 'shape', kind: 'rect', x: 0, y: 0, w: 100, h: 20, angle: Math.PI / 2 }
  const arrow: CanvasObject = { id: 'edge', kind: 'arrow', x: 50, y: 10, w: 200, h: 100,
    points: [[0, 0], [50, 100], [200, 0]], from: shape.id }
  const objects = new Map([[shape.id, shape], [arrow.id, arrow]])
  const rotated = visibleBounds(shape, objects)
  expect(rotated.x).toBeCloseTo(40)
  expect(rotated.y).toBeCloseTo(-40)
  expect(rotated.w).toBeCloseTo(20)
  expect(rotated.h).toBeCloseTo(100)
  const [start, end] = lineEnds(arrow, arrow, objects)
  expect(start.x).toBeCloseTo(66.25)
  expect(start.y).toBeCloseTo(42.5)
  expect(end).toEqual({ x: 250, y: 10 })
  expect(visibleBounds(arrow, objects).h).toBe(100)
  expect(lineRoute({ ...arrow, style: { route: 'curved' } }, arrow, objects).length).toBeGreaterThan(3)
})

test('persists multipoint lines and commits vertex insertion as one undoable edit', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const objects = async () => ((await (await request.get(api)).json()) as Board).objects
    await page.goto(origin + '/boards/' + board.id)
    await chooseTool(page, 'Line')
    await page.mouse.click(250, 200)
    await page.mouse.click(350, 300)
    await page.mouse.click(520, 220)
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await objects())[0]?.points?.length).toBe(3)
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    const midpoint = page.locator('[data-vertex="1"][data-midpoint]')
    await expect(midpoint).toBeVisible()
    const box = (await midpoint.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 50, box.y - 70, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await objects())[0]?.points?.length).toBe(4)
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await objects())[0]?.points?.length).toBe(3)
    await page.reload()
    await expect(page.locator('g[data-kind="line"]')).toBeVisible()
    expect((await objects())[0]?.points?.length).toBe(3)
  })
})

test('uses explicit layers across vector and text objects and retains seeded marks after moving', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const shape: CanvasObject = { id: 'shape', kind: 'rect', x: 140, y: 120, w: 200, h: 160,
      layer: 2, style: { roughness: 2, seed: 731, background: '#f8e9aa', fill: 'hachure' } }
    const note: CanvasObject = { id: 'note', kind: 'note', x: 175, y: 145, w: 120, h: 100, text: 'Under', layer: 1 }
    expect((await request.post(api, { data: { version: board.version, put: [shape, note] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const mark = page.locator('g[data-object="shape"]')
    const paths = mark.locator('path')
    await expect(mark).toBeVisible()
    const data = await paths.evaluateAll(elements => elements.map(element => element.getAttribute('d')))
    expect(data.length).toBeGreaterThan(2)
    const box = (await mark.boundingBox())!
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const hit = await page.evaluate(point => document.elementFromPoint(point.x, point.y)?.closest('[data-object]')?.getAttribute('data-object'), point)
    expect(hit).toBe(shape.id)
    await page.mouse.move(point.x, point.y)
    await page.mouse.down()
    await page.mouse.move(point.x + 40, point.y + 20)
    await page.mouse.up()
    await expect.poll(async () => {
      const next = (await (await request.get(api)).json()) as Board
      return next.objects.find(item => item.id === shape.id)?.x
    }).toBe(shape.x + 40)
    expect(await paths.evaluateAll(elements => elements.map(element => element.getAttribute('d')))).toEqual(data)
  })
})

test('rotates and resizes a shape, then skips its locked geometry', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const saved = async () => ((await (await request.get(api)).json()) as Board)
    const item: CanvasObject = { id: 'shape', kind: 'rect', x: 220, y: 120, w: 180, h: 100 }
    expect((await request.post(api, { data: { version: board.version, put: [item] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const mark = page.locator('g[data-object="shape"]')
    const box = (await mark.boundingBox())!
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.click(center.x, center.y)
    const rotate = page.locator('[data-rotate]')
    const handle = (await rotate.boundingBox())!
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(center.x, center.y + 80)
    await page.mouse.up()
    await expect.poll(async () => (await saved()).objects[0]?.angle).toBeCloseTo(Math.PI / 2, 1)
    const resize = page.locator('[data-resize="se"]')
    const corner = (await resize.boundingBox())!
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
    await page.mouse.down()
    await page.mouse.move(corner.x + corner.width / 2 - 30, corner.y + corner.height / 2 + 40)
    await page.mouse.up()
    await expect.poll(async () => (await saved()).objects[0]?.w).toBeCloseTo(item.w + 40, 0)
    const current = await saved()
    const locked = { ...current.objects[0]!, locked: true }
    expect((await request.post(api, { data: { version: current.version, put: [locked] } })).ok()).toBe(true)
    await page.reload()
    const next = (await mark.boundingBox())!
    await page.mouse.move(next.x + next.width / 2, next.y + next.height / 2)
    await page.mouse.down()
    await page.mouse.move(next.x + next.width / 2 + 70, next.y + next.height / 2 + 40)
    await page.mouse.up()
    expect((await saved()).objects[0]?.x).toBe(locked.x)
  })
})

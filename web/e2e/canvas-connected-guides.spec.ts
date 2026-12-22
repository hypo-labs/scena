import { expect, test } from '@playwright/test'
import type { Board, CanvasObject, Point } from '../src/canvas/model'
import { bendAt, bendMiddle, lineBend, lineRoute, lineVertices } from '../src/canvas/geometry'
import { bendLine, connectionTies, dockGuides, dockMovement, moveEnd } from '../src/canvas/use-canvas-gestures'
import { exportDrawing, importDrawing } from '../src/canvas/interchange'
import { deletionChanges } from '../src/canvas/structure'
import { withBoard } from './canvas-fixture'

const left: CanvasObject = { id: 'left', kind: 'rect', x: 100, y: 100, w: 200, h: 100 }
const right: CanvasObject = { id: 'right', kind: 'rect', x: 500, y: 300, w: 100, h: 60 }
const arrow: CanvasObject = { id: 'arrow', kind: 'arrow', x: 200, y: 150, w: 350, h: 180, from: 'left', to: 'right' }
const asMap = (...objects: CanvasObject[]) => new Map(objects.map(object => [object.id, object]))

test('docks connected centers with hysteresis and ignores unconnected objects', () => {
  const objects = asMap(left, right, arrow, { ...right, id: 'loose', x: 900 })
  const ties = connectionTies([right], objects)
  expect(ties).toHaveLength(1)
  expect(connectionTies([left, right], objects)).toEqual([])
  expect(connectionTies([objects.get('loose')!], objects)).toEqual([])
  expect(dockMovement(ties, {}, { x: 0, y: -173 }, 1).docked).toEqual({})
  const caught = dockMovement(ties, {}, { x: 0, y: -175 }, 1)
  expect(caught.delta).toEqual({ x: 0, y: -180 })
  expect(dockMovement(ties, caught.docked, { x: 0, y: -189 }, 1).delta.y).toBe(-180)
  expect(dockMovement(ties, caught.docked, { x: 0, y: -192 }, 1).delta.y).toBe(-192)
  expect(dockMovement(ties, {}, { x: 0, y: -175 }, 2).docked).toEqual({})
  expect(dockMovement(ties, {}, { x: 0, y: -175 }, 1, 'y').docked).toEqual({})
  expect(dockGuides(ties, caught.docked, caught.delta, objects, 1)).toEqual([{ axis: 'y', at: 150, start: 82, end: 618,
    centers: [{ x: 550, y: 150 }, { x: 200, y: 150 }] }])
})

test('ties an object inside a moving frame', () => {
  const frame: CanvasObject = { id: 'frame', kind: 'frame', x: 400, y: 200, w: 300, h: 300 }
  const inner = { ...right, x: 100, y: 100, frame: frame.id }
  expect(connectionTies([frame], asMap(left, frame, inner, arrow))).toMatchObject([{ mine: 'right', from: { x: 550, y: 330 } }])
})

test('leaves a gap at docked ends that closes between adjacent objects', () => {
  const near = { ...right, x: 400, y: 120 }
  const [start, end] = lineVertices(arrow, arrow, asMap(left, near, arrow))
  expect(start!.x).toBeCloseTo(306.25)
  expect(end!.x).toBeCloseTo(393.75)
  const tight = lineVertices(arrow, arrow, asMap(left, { ...near, x: 304 }, arrow))
  expect(tight[0]!.x).toBeCloseTo(301)
  expect(tight[1]!.x).toBeCloseTo(303)
})

test('bends through the pointer, follows its objects, and straightens', () => {
  const level = { ...right, y: 120 }
  const objects = asMap(left, level, arrow)
  const bent = bendLine(arrow, { x: 0, y: 60 }, objects, 1)
  objects.set(arrow.id, bent)
  const route = lineRoute(bent, bent, objects)
  expect(route).toHaveLength(25)
  const [tail, tip] = lineVertices(bent, bent, objects) as [Point, Point]
  expect(route[12]).toEqual(bendMiddle(tail, tip, bent.bend!))
  // The chord moves with the curve. The bend settles on the pointer's distance from it.
  const chord = lineVertices(arrow, arrow, objects) as [Point, Point]
  const pointer = { x: (chord[0].x + chord[1].x) / 2, y: 210 }
  expect(bendAt(tail, tip, pointer)).toBeCloseTo(bent.bend!, 1)
  objects.set('right', { ...level, x: 900 })
  expect(lineBend(objects.get('arrow')!)).toBe(bent.bend)
  expect(lineRoute(bent, bent, objects).at(-1)!.x).toBeGreaterThan(850)
  objects.set('right', level)
  const straight = bendLine(bent, { x: 0, y: -58 }, objects, 1)
  expect(straight.bend).toBeUndefined()
  expect(straight.style?.route).toBe('straight')
  const flipped = { ...bent, flip_x: true }
  const moved = moveEnd(flipped, 'end', { x: 800, y: 400 }, undefined, objects)
  expect(lineBend(moved)).toBe(lineBend(flipped))
  const detached = deletionChanges(['right'], objects).put[0]!
  expect(lineBend(detached)).toBe(bent.bend)
})

test('keeps a bend through an Excalidraw export and import', async () => {
  const level = { ...right, y: 120 }
  const bent = bendLine(arrow, { x: 0, y: 60 }, asMap(left, level, arrow), 1)
  const asset = async () => { throw Error('unexpected image') }
  const restored = (await importDrawing(await exportDrawing([left, level, bent], asset), { x: 0, y: 0 }, asset)).objects.find(object => object.kind === 'arrow')!
  expect(restored.points).toHaveLength(2)
  expect(restored.bend).toBeCloseTo(bent.bend!)
  expect(restored.style?.route).toBe('curved')
})

test('shows the guide while dragging, frees it with Ctrl, and saves the aligned position and bend', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const read = async (id: string) => ((await (await request.get(api)).json()) as Board).objects.find(object => object.id === id)!
    expect((await request.post(api, { data: { version: board.version, put: [left, right, arrow] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const mark = page.locator('g[data-object="right"]')
    await expect(mark).toBeVisible()
    const box = (await mark.boundingBox())!
    const other = (await page.locator('g[data-object="left"]').boundingBox())!
    const zoom = box.width / (await read('right')).w
    const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const line = other.y + other.height / 2
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x, line + 40, { steps: 4 })
    await expect(page.locator('.canvas-dock-guide')).toHaveCount(0)
    await page.mouse.move(from.x, line + 4)
    await expect(page.locator('.canvas-dock-guide[data-axis="y"]')).toBeVisible()
    await expect(page.locator('.canvas-dock-center')).toHaveCount(2)
    await page.keyboard.down('Control')
    await page.mouse.move(from.x, line + 3)
    await expect(page.locator('.canvas-dock-guide')).toHaveCount(0)
    await page.keyboard.up('Control')
    await page.mouse.move(from.x, line + 4)
    await expect(page.locator('.canvas-dock-guide')).toHaveCount(1)
    await page.mouse.up()
    await expect(page.locator('.canvas-dock-guide')).toHaveCount(0)
    await expect.poll(async () => (await read('right')).y).toBeCloseTo(120)

    // The middle of the arrow lies halfway between the facing edges.
    await page.mouse.click((other.x + other.width + box.x) / 2 + 30 * zoom, line)
    const handle = page.locator('[data-midpoint][data-object="arrow"]')
    await expect(handle).toBeVisible()
    const middle = (await handle.boundingBox())!
    await page.mouse.move(middle.x + middle.width / 2, middle.y + middle.height / 2)
    await page.mouse.down()
    await page.mouse.move(middle.x + middle.width / 2, middle.y + middle.height / 2 + 50, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await read('arrow')).style?.route).toBe('curved')
    expect((await read('arrow')).bend).toBeGreaterThan(10)
    const moved = (await handle.boundingBox())!.y - middle.y
    expect(moved).toBeGreaterThan(40)
    expect(moved).toBeLessThan(60)
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await read('arrow')).bend).toBeUndefined()
  })
})

test('draws the optional alignment guides', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    expect((await request.post(origin + '/api/boards/' + board.id, { data: { version: board.version, put: [left, right] } })).ok()).toBe(true)
    await page.addInitScript(key => localStorage.setItem(key, '{"align":true}'), 'scena.canvas.view.' + board.id)
    await page.goto(origin + '/boards/' + board.id)
    const mark = page.locator('g[data-object="right"]')
    await expect(mark).toBeVisible()
    const box = (await mark.boundingBox())!
    const other = (await page.locator('g[data-object="left"]').boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + other.y - box.y + 3, { steps: 4 })
    await expect(page.locator('.canvas-snap-guide[data-axis="y"]')).toBeVisible()
    await page.mouse.up()
    await expect(page.locator('.canvas-snap-guide')).toHaveCount(0)
  })
})

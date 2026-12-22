import { expect, test } from '@playwright/test'
import type { Board, CanvasObject, Point } from '../src/canvas/model'
import { bucketFill, enclosedRegion } from '../src/canvas/bucket-fill'
import { elbowSegments, labelBounds, lineRoute, lineVertices, worldBounds } from '../src/canvas/geometry'
import { duplicateSelection, resizeMembership } from '../src/canvas/structure'
import { exportDrawing, importDrawing } from '../src/canvas/interchange'
import { moveElbowSegment, moveEnd, snapMovement } from '../src/canvas/use-canvas-gestures'
import { chooseTool, withBoard } from './canvas-fixture'

const shape = (id: string, x: number, y: number, w = 100, h = 100): CanvasObject => ({ id, kind: 'rect', x, y, w, h })
const asMap = (...objects: CanvasObject[]) => new Map(objects.map(object => [object.id, object]))

test('snaps to the first equally close guide at the zoom threshold for moves and resizes', () => {
  const start = { x: 0, y: 0 }
  const pointer = { pointer: 1, pointerType: 'mouse', start, screenStart: start, moved: true }
  const object = shape('moving', 0.25, 0.25)
  const move = { ...pointer, kind: 'move' as const, objects: [object], target: object.id }
  const resize = { ...pointer, kind: 'resize' as const, object, direction: 'se' }
  const settings = { grid: false, gridSize: 8, snap: false, snapSize: 8, align: true, midpoints: false,
    equalGaps: false, docking: false, binding: false, selection: 'overlap', wheel: 'zoom', keymap: 'scena' } as const
  const a = shape('a', 98.25, 102.25, 40, 40)
  const b = shape('b', 102.25, 98.25, 40, 40)
  for (const active of [move, resize]) {
    expect(snapMovement(active, start, asMap(object, a, b), settings, 4))
      .toEqual({ point: { x: -2, y: 2 }, guides: { x: a.x, y: a.y } })
    expect(snapMovement(active, start, asMap(object, b, a), settings, 4))
      .toEqual({ point: { x: 2, y: -2 }, guides: { x: b.x, y: b.y } })
    expect(snapMovement(active, start, asMap(object, a, b), settings, 5))
      .toEqual({ point: start, guides: {} })
  }
})

test('duplicates a single pie wedge in place, rotates its label, and wraps angles', () => {
  const wedge: CanvasObject = { ...shape('wedge', 10, 20, 200, 200), kind: 'ellipse',
    text: 'Slice', pie: { start: 5 - Math.PI * 2, end: 7 - Math.PI * 2 } }
  const copied = duplicateSelection([wedge.id], asMap(wedge)).objects[0]!
  expect(copied).toMatchObject({ x: wedge.x, y: wedge.y, text: 'Slice' })
  expect(copied.pie?.start).toBeCloseTo(7 - Math.PI * 2)
  expect(copied.pie!.end - copied.pie!.start).toBeCloseTo(2)
  expect(labelBounds(copied, asMap(copied))).not.toEqual(labelBounds(wedge, asMap(wedge)))
  const full = { ...wedge, pie: { start: 0, end: Math.PI * 2 } }
  expect(duplicateSelection([full.id], asMap(full)).objects[0]!.x).toBe(full.x + 28)
  expect(duplicateSelection([wedge.id], asMap(wedge), 0).objects[0]!.pie).toEqual(wedge.pie)
})

function inside(ring: Point[], point: Point) {
  let result = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!
    const b = ring[j]!
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) result = !result
  }
  return result
}

test('bucket fill preserves disconnected holes and paints an island independently', () => {
  const outer = shape('outer', 0, 0, 300, 220)
  const hole = shape('hole', 100, 60, 80, 80)
  const nested = shape('nested', 120, 80, 25, 25)
  const map = asMap(outer, hole, nested)
  const ring = enclosedRegion({ x: 20, y: 20 }, map)!
  expect(inside(ring, { x: 20, y: 20 })).toBe(true)
  expect(inside(ring, { x: 110, y: 70 })).toBe(false)
  expect(inside(ring, { x: 130, y: 90 })).toBe(false)
  const paint = bucketFill({ x: 20, y: 20 }, map)!
  map.set(paint.id, paint)
  const other = bucketFill({ x: 110, y: 70 }, map, 1, '#abc')!
  expect(other.id).not.toBe(paint.id)
  const polygon = other.points!.map(([x, y]) => ({ x: x + other.x, y: y + other.y }))
  expect(inside(polygon, { x: 110, y: 70 })).toBe(true)
  expect(inside(polygon, { x: 130, y: 90 })).toBe(false)
})

test('keeps a manually moved elbow segment fixed when an endpoint and obstacles change', () => {
  const a = shape('a', 0, 0)
  const b = shape('b', 360, 160)
  const arrow: CanvasObject = { id: 'arrow', kind: 'arrow', x: 50, y: 50, w: 360, h: 160,
    from: a.id, to: b.id, points: [[0, 0], [360, 160]], style: { route: 'elbow' } }
  const map = asMap(a, b, arrow)
  const segment = elbowSegments(arrow, arrow, map).find(segment => !segment.stub && segment.a.x === segment.b.x)!
  expect(segment).toBeDefined()
  const moved = moveElbowSegment(arrow, segment, { x: 40, y: 0 }, map)
  expect(moved.fixed_segments).toEqual([1])
  const vertices = lineVertices(moved, worldBounds(moved, map), map)
  const fixed = vertices.slice(1, 3)
  expect(fixed[0]!.x).toBe(segment.a.x + 40)
  map.set(b.id, { ...b, x: 500, y: 300 })
  const obstacle = shape('obstacle', fixed[0]!.x - 20, Math.min(fixed[0]!.y, fixed[1]!.y) + 10, 40, 40)
  map.set(obstacle.id, obstacle)
  const reconnected = moveEnd(moved, 'end', { x: 700, y: 350 }, undefined, map)
  const route = lineRoute(reconnected, worldBounds(reconnected, map), map)
  expect(route).toContainEqual(fixed[0])
  expect(route).toContainEqual(fixed[1])
  const index = route.findIndex(point => point.x === fixed[0]!.x && point.y === fixed[0]!.y)
  expect(route[index + 1]).toEqual(fixed[1])
})

test('resizing a frame retains partial members, detaches outside groups and adopts complete units', () => {
  const frame: CanvasObject = { ...shape('frame', 100, 100, 400, 300), kind: 'frame' }
  const retained = { ...shape('inside', 40, 30, 80, 40), frame: frame.id }
  const outside = { ...shape('outside', 310, 220, 30, 30), frame: frame.id }
  const partial = { ...shape('partial', 180, 100, 80, 60), frame: frame.id }
  const unframed = shape('free', 80, 100, 40, 40)
  const otherFrame: CanvasObject = { ...shape('other-frame', 30, 20, 500, 500), kind: 'frame' }
  const owned = { ...shape('owned', 50, 80, 20, 20), frame: otherFrame.id }
  const objects = asMap(frame, retained, outside, partial, unframed, otherFrame, owned)
  const next = { ...frame, x: 60, y: 70, w: 270, h: 190 }
  const changes = resizeMembership([next], objects)
  const saved = new Map(objects)
  for (const change of changes) saved.set(change.id, change)
  expect(saved.get(retained.id)?.frame).toBe(frame.id)
  expect(worldBounds(saved.get(retained.id)!, saved)).toEqual(worldBounds(retained, objects))
  expect(saved.get(partial.id)?.frame).toBe(frame.id)
  expect(saved.get(outside.id)?.frame).toBeUndefined()
  expect(worldBounds(saved.get(outside.id)!, saved)).toEqual(worldBounds(outside, objects))
  expect(saved.get(unframed.id)?.frame).toBe(frame.id)
  expect(worldBounds(saved.get(unframed.id)!, saved)).toEqual(worldBounds(unframed, objects))
  expect(saved.get(owned.id)?.frame).toBe(otherFrame.id)
})

test('restores erased marks with Alt before a single undoable eraser release', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const read = async () => ((await (await request.get(api)).json()) as Board).objects
    const items = [shape('left', 180, 200), shape('right', 380, 200)]
    expect((await request.post(api, { data: { version: board.version, put: items } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const a = (await page.locator('g[data-object="left"]').boundingBox())!
    const b = (await page.locator('g[data-object="right"]').boundingBox())!
    await chooseTool(page, 'Eraser')
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 })
    expect(await read()).toHaveLength(2)
    await page.keyboard.down('Alt')
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + 20, { steps: 2 })
    await page.mouse.up()
    await page.keyboard.up('Alt')
    await expect.poll(async () => (await read()).map(item => item.id)).toEqual(['right'])
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await read()).length).toBe(2)
  })
})

test('renders bucket holes and duplicates the next wedge through the editor', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const read = async () => ((await (await request.get(api)).json()) as Board).objects
    const outer = shape('outer', 180, 180, 260, 240)
    const hole = shape('hole', 265, 250, 80, 80)
    const wedge: CanvasObject = { ...shape('wedge', 540, 200, 180, 180), kind: 'ellipse',
      pie: { start: 0, end: Math.PI / 2 }, text: 'Quarter' }
    expect((await request.post(api, { data: { version: board.version, put: [outer, hole, wedge] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const outerBox = (await page.locator('g[data-object="outer"]').boundingBox())!
    const holeBox = (await page.locator('g[data-object="hole"]').boundingBox())!
    await chooseTool(page, 'Bucket fill')
    const fillPoint = { x: outerBox.x + 20, y: outerBox.y + 20 }
    await page.mouse.click(fillPoint.x, fillPoint.y)
    await expect.poll(async () => (await read()).find(object => object.kind === 'line' && object.closed)).toBeTruthy()
    const paint = (await read()).find(object => object.kind === 'line' && object.closed)!
    const fill = page.locator(`g[data-object="${paint.id}"] path[fill="#f5cc79"]`)
    await expect(fill).toBeVisible()
    const contains = (point: Point) => fill.evaluate((element, { x, y }) => {
      const path = element as SVGGeometryElement
      const local = new DOMPoint(x, y).matrixTransform(path.getScreenCTM()!.inverse())
      return path.isPointInFill(local)
    }, point)
    expect(await contains(fillPoint)).toBe(true)
    const center = { x: holeBox.x + holeBox.width / 2, y: holeBox.y + holeBox.height / 2 }
    expect(await contains(center)).toBe(false)
    await chooseTool(page, 'Bucket fill')
    await page.mouse.click(center.x, center.y)
    await expect.poll(async () => (await read()).filter(object => object.kind === 'line' && object.closed).length).toBe(2)
    const wedgeBox = (await page.locator('g[data-object="wedge"]').boundingBox())!
    await page.getByRole('button', { name: 'Select', exact: true }).click()
    await page.mouse.click(wedgeBox.x + wedgeBox.width / 2, wedgeBox.y + wedgeBox.height / 2)
    await page.keyboard.press('Control+d')
    await expect.poll(async () => (await read()).filter(object => object.kind === 'ellipse').length).toBe(2)
    const copy = (await read()).find(object => object.kind === 'ellipse' && object.id !== wedge.id)!
    expect(copy).toMatchObject({ x: wedge.x, y: wedge.y })
    expect(copy.pie?.start).toBeCloseTo(Math.PI / 2)
    expect(copy.pie?.end).toBeCloseTo(Math.PI)
  })
})

test('drags an auto-routed elbow segment, reconnects its end and keeps the fixed span after reload', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const read = async () => ((await (await request.get(api)).json()) as Board).objects
    const edge: CanvasObject = { id: 'edge', kind: 'arrow', x: 180, y: 200, w: 320, h: 160,
      points: [[0, 0], [320, 160]], style: { route: 'elbow' } }
    expect((await request.post(api, { data: { version: board.version, put: [edge] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const arrow = page.locator('g[data-object="edge"]')
    await expect(arrow).toBeVisible()
    const path = arrow.locator('.canvas-line-hit')
    const location = await path.evaluate(element => {
      const path = element as SVGPathElement
      const point = path.getPointAtLength(path.getTotalLength() / 4)
      const screen = new DOMPoint(point.x, point.y).matrixTransform(path.getScreenCTM()!)
      return { x: screen.x, y: screen.y }
    })
    await page.mouse.click(location.x, location.y)
    const handle = page.locator('[data-elbow-segment][data-axis="x"]').first()
    await expect(handle).toBeVisible()
    // Drag the actual routed line away from its midpoint handle.
    await page.mouse.move(location.x, location.y)
    await page.mouse.down()
    await page.mouse.move(location.x + 80, location.y, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await read())[0]?.fixed_segments?.length).toBe(1)
    const moved = (await read())[0]!
    const fixed = moved.fixed_segments![0]!
    const pathBefore = moved.points!.slice(fixed, fixed + 2).map(([x, y]) => ({ x: moved.x + x, y: moved.y + y }))
    const endpoint = page.locator('[data-endpoint="end"]')
    const end = (await endpoint.boundingBox())!
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2)
    await page.mouse.down()
    await page.mouse.move(end.x + end.width / 2 + 110, end.y + end.height / 2 + 65, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await read())[0]?.w).toBeGreaterThan(moved.w)
    await page.reload()
    const saved = (await read())[0]!
    expect(saved.fixed_segments).toEqual([fixed])
    expect(saved.points!.slice(fixed, fixed + 2).map(([x, y]) => ({ x: saved.x + x, y: saved.y + y }))).toEqual(pathBefore)
  })
})

test('resizes a frame and saves its membership and geometry as one undoable edit', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const read = async () => ((await (await request.get(api)).json()) as Board).objects
    const frame: CanvasObject = { ...shape('frame', 180, 150, 340, 280), kind: 'frame' }
    const inside = { ...shape('inside', 30, 24, 60, 50), frame: frame.id }
    const outside = { ...shape('outside', 250, 200, 60, 50), frame: frame.id }
    const items = [frame, inside, outside]
    const state = await request.post(api, { data: { version: board.version, put: items } })
    expect(state.ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const card = page.locator('[data-object="frame"][data-kind="frame"]')
    const bounds = (await card.boundingBox())!
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + 1)
    const handle = card.locator('[data-resize="se"]')
    await expect(handle).toBeVisible()
    const corner = (await handle.boundingBox())!
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2)
    await page.mouse.down()
    await page.mouse.move(corner.x + corner.width / 2 - 170, corner.y + corner.height / 2 - 140, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await read()).find(object => object.id === outside.id)?.frame).toBeUndefined()
    const after = (await read()).find(object => object.id === outside.id)!
    expect(after).toMatchObject({ x: frame.x + outside.x, y: frame.y + outside.y })
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await read()).find(object => object.id === outside.id)?.frame).toBe(frame.id)
  })
})

test('preserves fixed elbow segments in an Excalidraw exchange', async () => {
  const source: CanvasObject = { id: 'edge', kind: 'arrow', x: 0, y: 0, w: 200, h: 40,
    points: [[0, 0], [40, 40], [160, 40], [200, 0]], fixed_segments: [1], style: { route: 'elbow' } }
  const asset = async () => { throw Error('unexpected image') }
  const exported = await exportDrawing([source], asset)
  expect(exported.elements[0]?.fixedSegments).toEqual([{ index: 2, start: [40, 40], end: [160, 40] }])
  const imported = await importDrawing(exported, { x: 100, y: 100 }, asset)
  expect(imported.objects[0]?.fixed_segments).toEqual([1])
})

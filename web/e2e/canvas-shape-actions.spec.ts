import { expect, test } from '@playwright/test'
import type { Board, CanvasObject, Point } from '../src/canvas/model'
import { enclosedRegion } from '../src/canvas/bucket-fill'
import { recognizeShape } from '../src/canvas/recognize-shape'
import { groupSelection, groupPath, ungroupSelection, duplicateSelection, detachFromFrame, selectFrameChildren, deletionChanges } from '../src/canvas/structure'
import { convertShape, flowchartSibling, pasteAppearance, wrapText, unwrapText } from '../src/canvas/shape-actions'
import { lineEnds, lineRoute, lineVertices, fixedPort } from '../src/canvas/geometry'
import { chooseTool, withBoard } from './canvas-fixture'

function segment(id: string, a: Point, b: Point): CanvasObject {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { id, kind: 'line', x, y, w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y),
    points: [[a.x - x, a.y - y], [b.x - x, b.y - y]] }
}

test('finds distinct enclosed regions between joined and intersecting segments', () => {
  const points = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }]
  const shapes = points.map((point, i) => segment(String(i), point, points[(i + 1) % points.length]!))
  shapes.push(segment('split', { x: 50, y: -10 }, { x: 50, y: 110 }))
  const map = new Map(shapes.map(item => [item.id, item]))
  const region = enclosedRegion({ x: 20, y: 30 }, map)!
  expect(region.length).toBe(4)
  expect(Math.max(...region.map(point => point.x))).toBe(50)
  expect(enclosedRegion({ x: 150, y: 30 }, map)).toBeUndefined()
  expect(enclosedRegion({ x: 75, y: 30 }, map)?.every(point => point.x >= 50)).toBe(true)
})

test('recognizes simple pen strokes and retains a scribble', () => {
  const ink = (points: [number, number][]): CanvasObject => ({ id: 'ink', kind: 'draw', x: 0, y: 0, w: 100, h: 80, points })
  expect(recognizeShape(ink([[0, 0], [100, 0], [100, 80], [0, 80], [0, 0]])).kind).toBe('rect')
  expect(recognizeShape(ink([[50, 0], [100, 40], [50, 80], [0, 40], [50, 0]])).kind).toBe('diamond')
  expect(recognizeShape(ink(Array.from({ length: 33 }, (_, i) => {
    const angle = i * Math.PI / 16
    return [50 + Math.cos(angle) * 50, 40 + Math.sin(angle) * 40]
  }))).kind).toBe('ellipse')
  expect(recognizeShape(ink([[0, 0], [40, 1], [80, 0], [100, 0]])).kind).toBe('line')
  expect(recognizeShape(ink([[0, 0], [60, 0], [100, 0], [82, -13]])).kind).toBe('arrow')
  expect(recognizeShape(ink([[0, 0], [80, 60], [5, 65], [100, 0], [30, 80]])).kind).toBe('draw')
})

test('retains nested group paths and links through regrouping, ungrouping, and duplication', () => {
  const item: CanvasObject = { id: 'a', kind: 'rect', x: 0, y: 0, w: 80, h: 60, link: '#b' }
  const others = [{ ...item, id: 'b', x: 110, link: undefined }, { ...item, id: 'c', x: 220, link: undefined }]
  const map = new Map([item, ...others].map(object => [object.id, object]))
  const first = groupSelection(['a', 'b'], map)
  for (const object of first) map.set(object.id, object)
  const nested = groupSelection(['a', 'c'], map)
  expect(nested).toHaveLength(3)
  expect(groupPath(nested.find(object => object.id === 'a')!)).toHaveLength(2)
  for (const object of nested) map.set(object.id, object)
  const clone = duplicateSelection(['a', 'b', 'c'], map).objects
  const a = clone.find(object => object.link)!
  expect(clone.some(object => '#' + object.id === a.link)).toBe(true)
  expect(groupPath(a)).toHaveLength(2)
  const ungrouped = ungroupSelection(['a'], map)
  expect(ungrouped.find(object => object.id === 'a')?.group).toBe(first[0]?.group)
  expect(ungrouped.find(object => object.id === 'c')?.group).toBeUndefined()
  expect(convertShape(item, 'ellipse').kind).toBe('ellipse')
  expect(pasteAppearance(item, { style: { text_color: '#abc', route: 'elbow' } }).style).toEqual({ text_color: '#abc' })
  const sibling = flowchartSibling(item, 'down', map)
  expect(sibling?.objects[1]).toMatchObject({ kind: 'arrow', from: item.id, to: sibling?.objects[0]?.id })
})

test('preserves a specified local port through rotation and resize', () => {
  const shape: CanvasObject = { id: 'shape', kind: 'rect', x: 0, y: 0, w: 100, h: 20, angle: Math.PI / 2 }
  const map = new Map([[shape.id, shape]])
  const port = fixedPort(shape, { x: 40, y: 35 }, map)
  const arrow: CanvasObject = { id: 'arrow', kind: 'arrow', x: 0, y: 0, w: 300, h: 200, from: shape.id, from_port: port }
  const [point] = lineEnds(arrow, arrow, map)
  expect(point.x).toBeCloseTo(40)
  expect(point.y).toBeCloseTo(35)
  map.set(shape.id, { ...shape, x: 100, angle: 0 })
  const [moved] = lineEnds(arrow, arrow, map)
  expect(moved.x).toBeCloseTo(175)
  expect(moved.y).toBeCloseTo(20)
})

test('fills a bounded face and saves a recognized pen shape through normal tools', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const state = async () => ((await (await request.get(api)).json()) as Board)
    const item: CanvasObject = { id: 'shape', kind: 'rect', x: 180, y: 150, w: 220, h: 180 }
    expect((await request.post(api, { data: { version: board.version, put: [item] } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const mark = page.locator('g[data-object="shape"]')
    const box = (await mark.boundingBox())!
    await chooseTool(page, 'Bucket fill')
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect.poll(async () => (await state()).objects.find(object => object.closed)).toMatchObject({
      kind: 'line', color: 'transparent', closed: true, style: { background: '#f5cc79', fill: 'solid' },
    })
    await chooseTool(page, 'Draw to shape')
    await page.mouse.move(550, 160)
    await page.mouse.down()
    await page.mouse.move(700, 160, { steps: 12 })
    await page.mouse.move(700, 260, { steps: 12 })
    await page.mouse.move(550, 260, { steps: 12 })
    await page.mouse.move(550, 160, { steps: 12 })
    await page.mouse.up()
    await expect.poll(async () => (await state()).objects.filter(object => object.kind === 'rect').length).toBe(2)
  })
})

test('routes elbows around an obstacle while keeping every stored waypoint', () => {
  const arrow: CanvasObject = { id: 'route', kind: 'arrow', x: 0, y: 0, w: 200, h: 0,
    points: [[0, 0], [200, 0]], style: { route: 'elbow' } }
  const obstacle: CanvasObject = { id: 'obstacle', kind: 'rect', x: 70, y: -20, w: 60, h: 40 }
  const map = new Map([[arrow.id, arrow], [obstacle.id, obstacle]])
  const route = lineRoute(arrow, arrow, map)
  expect(route).toEqual([{ x: 0, y: 0 }, { x: 0, y: -34 }, { x: 200, y: -34 }, { x: 200, y: 0 }])
  const bent = { ...arrow, points: [[0, 0], [45, 60], [200, 0]] as [number, number][] }
  const points = lineRoute(bent, bent, map)
  expect(points).toContainEqual({ x: 45, y: 60 })
})

test('wraps text, increments numbered labels and detaches frame members', () => {
  const text: CanvasObject = { id: 'txt', kind: 'text', x: 20, y: 20, w: 80, h: 45, text: 'Step 09' }
  const shape = wrapText(text, 'diamond')
  expect(shape).toMatchObject({ kind: 'diamond', text: text.text, id: text.id })
  expect(unwrapText(shape)).toMatchObject({ kind: 'text', text: text.text, id: text.id })
  const frame: CanvasObject = { id: 'frame', kind: 'frame', x: 80, y: 120, w: 400, h: 300 }
  const child = { ...text, frame: frame.id }
  const map = new Map([[frame.id, frame], [child.id, child]])
  expect(selectFrameChildren(frame.id, map)).toEqual([child.id])
  expect(detachFromFrame([child.id], map)[0]).toMatchObject({ x: 100, y: 140, frame: undefined })
  expect(duplicateSelection([child.id], map, 28, true).objects[0]?.text).toBe('Step 10')
  for (const [label, expected] of [['A. Start', 'B. Start'], ['Option Z', 'Option AA'], ['Option AA', 'Option AB'], ['01) Approve', '02) Approve'], ['Next. Review', 'Next. Review']]) {
    const item = { ...child, text: label }
    expect(duplicateSelection([item.id], new Map([[frame.id, frame], [item.id, item]]), 28, true).objects[0]?.text).toBe(expected)
  }
})

test('resizes and rotates a multi-selection atomically', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const state = async () => ((await (await request.get(api)).json()) as Board)
    const items: CanvasObject[] = [
      { id: 'a', kind: 'rect', x: 200, y: 220, w: 100, h: 80 },
      { id: 'b', kind: 'ellipse', x: 400, y: 220, w: 100, h: 80 },
    ]
    expect((await request.post(api, { data: { version: board.version, put: items } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    await page.locator('.canvas-stage').focus()
    await page.keyboard.press('Control+a')
    const group = page.locator('[data-group-transform]')
    await expect(group).toBeVisible()
    const resize = (await group.locator('[data-resize="se"]').boundingBox())!
    await page.mouse.move(resize.x + resize.width / 2, resize.y + resize.height / 2)
    await page.mouse.down()
    await page.mouse.move(resize.x + resize.width / 2 + 150, resize.y + resize.height / 2 + 40)
    await page.mouse.up()
    await expect.poll(async () => (await state()).objects.map(object => object.w)).toEqual([150, 150])
    const rotate = (await group.locator('[data-rotate]').boundingBox())!
    const bounds = (await group.boundingBox())!
    await page.mouse.move(rotate.x + rotate.width / 2, rotate.y + rotate.height / 2)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2 + 100)
    await page.mouse.up()
    await expect.poll(async () => (await state()).objects.map(object => Math.round((object.angle ?? 0) * 10))).toEqual([16, 16])
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await state()).objects.every(object => object.angle === undefined)).toBe(true)
    await page.keyboard.press('Control+z')
    await expect.poll(async () => (await state()).objects.map(object => object.w)).toEqual([100, 100])
  })
})

test('edits multiple polygon vertices and drags an arrow label', async ({ page, request }) => {
  await withBoard(request, async (origin, board) => {
    const api = origin + '/api/boards/' + board.id
    const state = async () => ((await (await request.get(api)).json()) as Board)
    const items: CanvasObject[] = [
      { id: 'polygon', kind: 'line', x: 180, y: 170, w: 200, h: 180, closed: true,
        points: [[20, 0], [180, 0], [200, 80], [100, 180], [0, 80]] },
      { id: 'arrow', kind: 'arrow', x: 450, y: 190, w: 240, h: 0,
        points: [[0, 0], [240, 0]], text: 'Move this' },
    ]
    expect((await request.post(api, { data: { version: board.version, put: items } })).ok()).toBe(true)
    await page.goto(origin + '/boards/' + board.id)
    const polygon = page.locator('g[data-kind="line"]')
    const box = (await polygon.boundingBox())!
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const vertex = (index: number) => page.locator(`[data-object="polygon"][data-vertex="${index}"]:not([data-midpoint])`)
    await vertex(1).click()
    await vertex(3).click({ modifiers: ['Shift'] })
    await expect(page.locator('[data-selected-vertex]')).toHaveCount(2)
    await page.keyboard.press('Control+d')
    await expect.poll(async () => (await state()).objects.find(item => item.id === 'polygon')?.points?.length).toBe(7)
    await expect(page.locator('[data-selected-vertex]')).toHaveCount(2)
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await state()).objects.find(item => item.id === 'polygon')?.points?.length).toBe(5)
    await vertex(1).click()
    await vertex(3).click({ modifiers: ['Shift'] })
    await page.keyboard.press('Delete')
    await expect.poll(async () => (await state()).objects.find(item => item.id === 'polygon')?.points?.length).toBe(3)
    const arrow = page.locator('g[data-kind="arrow"]')
    const arrowBox = (await arrow.boundingBox())!
    await page.mouse.click(arrowBox.x + arrowBox.width * .25, arrowBox.y + arrowBox.height / 2)
    const label = page.locator('[data-label-position]')
    await expect(label).toBeVisible()
    const handle = (await label.boundingBox())!
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down()
    await page.mouse.move(handle.x + handle.width / 2 + 60, handle.y + handle.height / 2, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await state()).objects.find(item => item.id === 'arrow')?.style?.label_position).toBeCloseTo(.75, 1)
  })
})

test('deleting a bound shape detaches its annotation arrow and deletes its presentation link', () => {
  const left: CanvasObject = { id: 'left', kind: 'rect', x: 0, y: 0, w: 100, h: 100 }
  const right: CanvasObject = { ...left, id: 'right', x: 300 }
  const arrow: CanvasObject = { id: 'arrow', kind: 'arrow', x: 50, y: 50, w: 300, h: 100,
    from: left.id, to: right.id, from_port: [1, .5], points: [[0, 0], [150, 100], [300, 0]] }
  const connection: CanvasObject = { ...arrow, id: 'connection', kind: 'connection' }
  const objects = new Map([left, right, arrow, connection].map(item => [item.id, item]))
  const change = deletionChanges([left.id], objects)
  expect(change.remove).toEqual([left.id, connection.id])
  expect(change.put).toHaveLength(1)
  const detached = change.put[0]!
  expect(detached).toMatchObject({ id: arrow.id, from: undefined, from_port: undefined, to: right.id })
  expect(lineVertices(detached, detached, objects)).toEqual(lineVertices(arrow, arrow, objects))
})

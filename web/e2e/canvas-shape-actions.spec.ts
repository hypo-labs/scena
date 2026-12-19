import { expect, test } from '@playwright/test'
import type { Board, CanvasObject, Point } from '../src/canvas/model'
import { enclosedRegion } from '../src/canvas/bucket-fill'
import { recognizeShape } from '../src/canvas/recognize-shape'
import { groupSelection, groupPath, ungroupSelection, duplicateSelection } from '../src/canvas/structure'
import { convertShape, flowchartSibling, pasteAppearance } from '../src/canvas/shape-actions'
import { lineEnds, fixedPort } from '../src/canvas/geometry'
import { withBoard } from './canvas-fixture'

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
    await page.getByRole('button', { name: 'Fill region' }).click()
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await expect.poll(async () => (await state()).objects.find(object => object.closed)).toMatchObject({
      kind: 'line', color: 'transparent', closed: true, style: { background: '#f5cc79', fill: 'solid' },
    })
    await page.getByRole('button', { name: 'Recognize shape' }).click()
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

import { assert, expect, test } from 'vitest'
import { routeFraction, routePosition, screenPoint, worldBounds, worldPoint, zoomAt } from '../src/canvas/geometry'
import { applyChanges, type CanvasObject } from '../src/canvas/model'
import { resizeMembership } from '../src/canvas/structure'
import { resizeSelection, rotateSelection, transformBounds, transformRoots } from '../src/canvas/transforms'

function objectsOf(...items: CanvasObject[]) {
  return new Map(items.map(item => [item.id, item]))
}

test.each([
  { factor: 0.000001, zoom: 0.00005 },
  { factor: 1.25, zoom: 2.5 },
  { factor: 100, zoom: 30 },
])('zooming to $zoom keeps the same canvas point under the pointer', ({ factor, zoom }) => {
  const camera = { x: -240, y: 80, zoom: 2 }
  const pointer = { x: 351.5, y: 124.25 }
  const anchor = worldPoint(pointer, camera)
  expect(anchor).toEqual({ x: -64.25, y: 142.125 })
  const next = zoomAt(camera, factor, pointer)
  expect(next.zoom).toBe(zoom)
  const projected = screenPoint(anchor, next)
  expect(projected.x).toBeCloseTo(pointer.x, 8)
  expect(projected.y).toBeCloseTo(pointer.y, 8)
})

test('a selection rotates around one world pivot across frame boundaries', () => {
  const frame: CanvasObject = { id: 'frame', kind: 'frame', x: -160, y: -40, w: 200, h: 200 }
  const left: CanvasObject = { id: 'left', kind: 'rect', frame: frame.id, x: 40, y: 130, w: 40, h: 20 }
  const right: CanvasObject = { id: 'right', kind: 'rect', x: 80, y: 90, w: 40, h: 20 }
  const objects = objectsOf(frame, left, right)
  const bounds = transformBounds([left, right], objects)
  assert(bounds)
  expect(bounds).toEqual({ x: -120, y: 90, w: 240, h: 20 })
  const angle = Math.PI / 2
  expect(rotateSelection([left, right], bounds, angle, objects)).toEqual([
    { ...left, x: expect.closeTo(140), y: expect.closeTo(30), angle },
    { ...right, x: expect.closeTo(-20), y: expect.closeTo(190), angle },
  ])
})

test('the minimum card size limits the entire proportional resize, including stroke points', () => {
  const card: CanvasObject = { id: 'card', kind: 'artifact', review: 'review', x: 20, y: 40, w: 360, h: 240 }
  const stroke: CanvasObject = {
    id: 'ink', kind: 'draw', x: 420, y: 80, w: 100, h: 60, points: [[0, 0], [20, 60], [100, 40]],
  }
  const mark: CanvasObject = { id: 'mark', kind: 'rect', anchor: card.id, x: 40, y: 30, w: 80, h: 40 }
  const objects = objectsOf(card, stroke, mark)
  const roots = transformRoots([card.id, stroke.id, mark.id], objects)
  const bounds = transformBounds(roots, objects)
  assert(bounds)
  const result = resizeSelection(roots, bounds, 'nw', { x: 600, y: 300 }, objects, true)
  expect(result).toMatchObject([
    { id: card.id, x: 270, y: 160, w: 180, h: 120 },
    { id: stroke.id, x: 470, y: 180, w: 50, h: 30, points: [[0, 0], [10, 30], [50, 20]] },
  ])
  expect(stroke.points).toEqual([[0, 0], [20, 60], [100, 40]])
})

test('resizing adjacent frames transfers a whole group without shifting anchored marks in either order', () => {
  const left: CanvasObject = { id: 'left', kind: 'frame', x: -300, y: 20, w: 400, h: 300 }
  const right: CanvasObject = { ...left, id: 'right', x: 100 }
  const card: CanvasObject = {
    id: 'card', kind: 'artifact', review: 'review', frame: left.id, group: 'pair', x: 120, y: 60, w: 180, h: 120,
  }
  const note: CanvasObject = { id: 'note', kind: 'note', frame: left.id, group: 'pair', x: 310, y: 60, w: 60, h: 60 }
  const mark: CanvasObject = { id: 'mark', kind: 'rect', anchor: card.id, x: 40, y: 30, w: 80, h: 40 }
  const smaller = { ...left, w: 100 }
  const larger = { ...right, x: -200, w: 700 }
  for (const { items, frames } of [
    { items: [left, right, card, note, mark], frames: [smaller, larger] },
    { items: [mark, note, card, right, left], frames: [larger, smaller] },
  ]) {
    const changes = resizeMembership(frames, objectsOf(...items)).map(after => ({ id: after.id, after }))
    const saved = objectsOf(...applyChanges(items, changes))
    expect(saved.get(card.id)).toEqual({ ...card, frame: right.id, x: 20 })
    expect(saved.get(note.id)).toEqual({ ...note, frame: right.id, x: 210 })
    const anchored = saved.get(mark.id)
    assert(anchored)
    expect(worldBounds(anchored, saved)).toEqual({ x: -140, y: 110, w: 80, h: 40 })
  }
})

test('connector labels keep their distance along the route across reversal and duplicate vertices', () => {
  for (const dx of [-100, -0.5, 25]) for (const dy of [2, -40]) {
    const corner = { x: dx, y: 0 }
    const route = [{ x: 0, y: 0 }, corner, corner, { x: dx, y: dy }]
    const reverse = [...route].reverse()
    const length = Math.abs(dx) + Math.abs(dy)
    for (const fraction of [0, .1, .5, .8, 1]) {
      const point = routePosition(route, fraction)
      const backwards = routePosition(reverse, 1 - fraction)
      expect(Math.abs(point.x) + Math.abs(point.y)).toBeCloseTo(length * fraction, 8)
      expect(backwards.x).toBeCloseTo(point.x, 8)
      expect(backwards.y).toBeCloseTo(point.y, 8)
      expect(routeFraction(route, point)).toBeCloseTo(fraction, 8)
    }
  }
})

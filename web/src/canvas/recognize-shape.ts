import { boundsOfPoints } from './geometry'
import type { CanvasObject, Point } from './model'

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function distanceToSegment(point: Point, a: Point, b: Point) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const square = dx * dx + dy * dy
  const t = square ? Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / square)) : 0
  return distance(point, { x: a.x + dx * t, y: a.y + dy * t })
}

// Equal-distance samples make fast and slow parts of a pen stroke comparable.
function samples(points: Point[], count: number) {
  const lengths = points.slice(1).map((point, i) => distance(point, points[i]!))
  const total = lengths.reduce((sum, length) => sum + length, 0)
  if (!total) return points
  let index = 0
  let passed = 0
  return Array.from({ length: count }, (_, i) => {
    const at = i / (count - 1) * total
    while (index < lengths.length - 1 && passed + lengths[index]! < at) passed += lengths[index++]!
    const t = lengths[index]! ? (at - passed) / lengths[index]! : 0
    const start = points[index]!
    const end = points[index + 1]!
    return { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t }
  })
}

export function recognizeShape(ink: CanvasObject, zoom = 1): CanvasObject {
  if (ink.kind !== 'draw' || !ink.points || ink.points.length < 3) return ink
  const points = ink.points.map(([x, y]) => ({ x: ink.x + x, y: ink.y + y }))
  const bounds = boundsOfPoints(points)
  const size = Math.max(bounds.w, bounds.h)
  if (size * zoom < 25) return ink
  const stroke = samples(points, 64)
  const first = stroke[0]!
  const last = stroke.at(-1)!
  const perimeter = points.slice(1).reduce((sum, point, index) => sum + distance(point, points[index]!), 0)
  const { pressure, ...style } = ink.style ?? {}
  const next: CanvasObject = { ...ink, style, pressures: undefined, closed: undefined, points: undefined }

  if (distance(first, last) / perimeter > .13) {
    // A line or arrow uses a mostly straight shaft. A short final excursion
    // confined to the tip zone is the arrow's head.
    const tip = stroke.reduce((farthest, point) => distance(first, point) > distance(first, farthest) ? point : farthest, first)
    const length = distance(first, tip)
    if (length < size * .7) return ink
    const headSize = distance(last, tip)
    const shaft = stroke.filter(point => distance(point, tip) > length * .3)
    const deviation = Math.max(...shaft.map(point => distanceToSegment(point, first, tip)), 0)
    if (deviation > length * .10 || headSize > length * .42 || perimeter > length * 2) return ink
    const arrow = headSize > length * .08 && perimeter > length * 1.1
    const end = arrow ? tip : last
    if (!arrow && stroke.some(point => distanceToSegment(point, first, end) > length * .1)) return ink
    const box = boundsOfPoints([first, end])
    return { ...next, ...box, kind: arrow ? 'arrow' : 'line',
      points: [[first.x - box.x, first.y - box.y], [end.x - box.x, end.y - box.y]] }
  }

  if (Math.min(bounds.w, bounds.h) * zoom < 10 || perimeter > 1.6 * 2 * (bounds.w + bounds.h)) return ink
  const normalized = stroke.map(point => ({
    x: Math.abs((point.x - bounds.x) / bounds.w * 2 - 1),
    y: Math.abs((point.y - bounds.y) / bounds.h * 2 - 1),
  }))
  const error = (radius: (point: Point) => number) => Math.sqrt(normalized.reduce((sum, point) =>
    sum + (radius(point) - 1) ** 2, 0) / normalized.length)
  const candidates = [
    { kind: 'rect' as const, error: error(point => Math.max(point.x, point.y)) },
    { kind: 'ellipse' as const, error: error(point => Math.hypot(point.x, point.y)) },
    { kind: 'diamond' as const, error: error(point => point.x + point.y) },
  ].sort((a, b) => a.error - b.error)
  const best = candidates[0]!
  // A loop must visit all quadrants. Reject strokes that double back along
  // one side or scribble in only half of the bounds.
  const quadrants = new Set(stroke.map(point => Number(point.x > bounds.x + bounds.w / 2) +
    2 * Number(point.y > bounds.y + bounds.h / 2)))
  if (best.error > .18 || quadrants.size < 4) return ink
  return { ...next, ...bounds, kind: best.kind }
}

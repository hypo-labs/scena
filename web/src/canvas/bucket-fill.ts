import { boundsOfPoints, clippingFrame, line, lineRoute, transformedPoint, worldBounds } from './geometry'
import type { Bounds, CanvasObject, Point } from './model'
import { requestId } from '../request-id'
import { placeInFrame } from './structure'

type Segment = [Point, Point]
const cross = (a: Point, b: Point) => a.x * b.y - a.y * b.x
const difference = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y })
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const interpolate = (a: Point, b: Point, t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

function polygonArea(points: Point[]) {
  return points.reduce((sum, point, i) => sum + cross(point, points[(i + 1) % points.length]!), 0) / 2
}

function contains(points: Point[], point: Point) {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i]!
    const b = points[j]!
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

function clipSegment([a, b]: Segment, bounds: Bounds): Segment | undefined {
  const dx = b.x - a.x
  const dy = b.y - a.y
  let start = 0
  let end = 1
  for (const [p, q] of [[-dx, a.x - bounds.x], [dx, bounds.x + bounds.w - a.x],
    [-dy, a.y - bounds.y], [dy, bounds.y + bounds.h - a.y]] as const) {
    if (p === 0) {
      if (q < 0) return
    } else if (p < 0) start = Math.max(start, q / p)
    else end = Math.min(end, q / p)
  }
  if (start > end) return
  return [interpolate(a, b, start), interpolate(a, b, end)]
}

function outline(object: CanvasObject, objects: Map<string, CanvasObject>): Segment[] {
  const bounds = worldBounds(object, objects)
  const { x, y, w, h } = bounds
  let points: Point[]
  let closed = false
  if (line(object)) {
    // Previously generated paint contributes no new boundaries.
    if (object.closed && object.color === 'transparent') return []
    points = lineRoute(object, bounds, objects)
    closed = !!object.closed
  } else {
    if (object.kind === 'rect') {
      points = [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }]
      closed = true
    } else if (object.kind === 'diamond') {
      points = [{ x: x + w / 2, y }, { x: x + w, y: y + h / 2 }, { x: x + w / 2, y: y + h }, { x, y: y + h / 2 }]
      closed = true
    } else if (object.kind === 'ellipse') {
      const start = object.pie?.start ?? 0
      const sweep = Math.max(-2 * Math.PI, Math.min(2 * Math.PI, (object.pie?.end ?? 2 * Math.PI) - start))
      points = Array.from({ length: 49 }, (_, i) => ({
        x: x + w / 2 + w / 2 * Math.cos(start + sweep * i / 48),
        y: y + h / 2 + h / 2 * Math.sin(start + sweep * i / 48),
      }))
      if (object.pie && Math.abs(sweep) < 2 * Math.PI) points.push({ x: x + w / 2, y: y + h / 2 })
      closed = true
    } else if (object.kind === 'draw') {
      points = (object.points ?? []).map(([px, py]) => ({ x: x + px, y: y + py }))
      closed = !!object.closed
    } else return []
    points = points.map(point => transformedPoint(point, bounds, object))
  }
  const segments: Segment[] = points.slice(1).map((point, i) => [points[i]!, point])
  if (closed && points.length > 2) segments.push([points.at(-1)!, points[0]!])
  const frame = clippingFrame(object, objects)
  return frame ? segments.flatMap(segment => {
    const clipped = clipSegment(segment, frame)
    return clipped ? [clipped] : []
  }) : segments
}

function cutAt(point: Point, [a, b]: Segment, tolerance: number) {
  const delta = difference(b, a)
  const v = difference(point, a)
  const denominator = delta.x * delta.x + delta.y * delta.y
  if (!denominator) return
  const t = (delta.x * v.x + delta.y * v.y) / denominator
  if (t >= 0 && t <= 1 && distance(interpolate(a, b, t), point) <= tolerance) return t
}

function faces(segments: Segment[], tolerance: number) {
  const cuts = segments.map(() => [0, 1])
  // Build a planar arrangement by splitting both segments at every crossing
  // and at nearby endpoints (including T junctions).
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i]!
    const r = difference(b, a)
    for (let j = i + 1; j < segments.length; j++) {
      const [c, d] = segments[j]!
      if (Math.max(a.x, b.x) + tolerance < Math.min(c.x, d.x) ||
        Math.max(c.x, d.x) + tolerance < Math.min(a.x, b.x) ||
        Math.max(a.y, b.y) + tolerance < Math.min(c.y, d.y) ||
        Math.max(c.y, d.y) + tolerance < Math.min(a.y, b.y)) continue
      const s = difference(d, c)
      const denominator = cross(r, s)
      if (Math.abs(denominator) > 1e-8) {
        const offset = difference(c, a)
        const t = cross(offset, s) / denominator
        const u = cross(offset, r) / denominator
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
          cuts[i]!.push(t)
          cuts[j]!.push(u)
        }
      }
      for (const end of [a, b]) {
        const t = cutAt(end, segments[j]!, tolerance)
        if (t !== undefined) cuts[j]!.push(t)
      }
      for (const end of [c, d]) {
        const t = cutAt(end, segments[i]!, tolerance)
        if (t !== undefined) cuts[i]!.push(t)
      }
    }
  }
  const nodes: Point[] = []
  const adjacent: Set<number>[] = []
  const buckets = new Map<string, number[]>()
  const nodeFor = (point: Point) => {
    const x = Math.floor(point.x / tolerance)
    const y = Math.floor(point.y / tolerance)
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const id of buckets.get(`${x + dx},${y + dy}`) ?? []) {
        if (distance(point, nodes[id]!) <= tolerance) return id
      }
    }
    const id = nodes.length
    nodes.push(point)
    adjacent.push(new Set())
    const key = `${x},${y}`
    const bucket = buckets.get(key) ?? []
    bucket.push(id)
    buckets.set(key, bucket)
    return id
  }
  for (let index = 0; index < cuts.length; index++) {
    const [a, b] = segments[index]!
    const positions = cuts[index]!.sort((l, r) => l - r)
    let previous = nodeFor(a)
    for (const t of positions.slice(1)) {
      const node = nodeFor(interpolate(a, b, t))
      if (node !== previous) {
        adjacent[previous]!.add(node)
        adjacent[node]!.add(previous)
      }
      previous = node
    }
  }
  if (nodes.length > 8192) return []
  const neighbors = adjacent.map((list, i) => Array.from(list).sort((a, b) => {
    const u = difference(nodes[a]!, nodes[i]!)
    const v = difference(nodes[b]!, nodes[i]!)
    return Math.atan2(u.y, u.x) - Math.atan2(v.y, v.x)
  }))
  const visited = new Set<string>()
  const result: Point[][] = []
  for (let i = 0; i < nodes.length; i++) {
    for (const j of neighbors[i]!) {
      const polygon: Point[] = []
      let a = i
      let b = j
      // Follow the half-edge immediately clockwise from the incoming edge.
      // Positive area identifies the bounded faces in screen coordinates.
      while (!visited.has(`${a},${b}`)) {
        visited.add(`${a},${b}`)
        polygon.push(nodes[a]!)
        const next = neighbors[b]!
        const back = next.indexOf(a)
        const c = next[(back + next.length - 1) % next.length]!
        a = b
        b = c
      }
      if (a === i && b === j && polygon.length >= 3 && polygonArea(polygon) > tolerance * tolerance * 4) result.push(polygon)
    }
  }
  return result
}

function cutHole(ring: Point[], hole: Point[]) {
  let distanceBetween = Infinity
  let outside = 0
  let inside = 0
  for (let i = 0; i < ring.length; i++) for (let j = 0; j < hole.length; j++) {
    const gap = distance(ring[i]!, hole[j]!)
    if (gap < distanceBetween) { distanceBetween = gap; outside = i; inside = j }
  }
  const reverse = [...hole.slice(inside), ...hole.slice(0, inside)].reverse()
  // Repeat both bridge endpoints. The contour's reverse winding leaves a hole
  // under nonzero and even-odd fills alike.
  return [...ring.slice(0, outside + 1), hole[inside]!, ...reverse, ring[outside]!, ...ring.slice(outside + 1)]
}

export function enclosedRegion(point: Point, objects: Map<string, CanvasObject>, zoom = 1): Point[] | undefined {
  const tolerance = Math.max(.15, 2 / zoom)
  const segments = Array.from(objects.values()).filter(object => (object.style?.opacity ?? 100) > 0)
    .flatMap(object => outline(object, objects)).filter(segment => distance(...segment) > tolerance / 10)
  // Bound quadratic intersection work for dense boards. Search near the click
  // first if the full board is above the segment budget.
  const radius = 900 / zoom
  const candidates = segments.length <= 1024 ? segments : segments.filter(segment =>
    clipSegment(segment, { x: point.x - radius, y: point.y - radius, w: radius * 2, h: radius * 2 }))
  if (candidates.length > 1024) return
  const bounded = faces(candidates, tolerance).sort((a, b) => polygonArea(a) - polygonArea(b))
  const face = bounded.find(polygon => contains(polygon, point))
  if (!face) return
  let ring = face
  const holes = bounded.filter(polygon => polygon !== face && polygon.every(vertex => contains(face, vertex)) &&
    !contains(polygon, point))
  // Only direct islands need bridges; a nested contour is already unpainted.
  for (const hole of holes) {
    if (holes.some(other => other !== hole && polygonArea(other) > polygonArea(hole) && hole.every(vertex => contains(other, vertex)))) continue
    ring = cutHole(ring, hole)
  }
  return ring.length <= 2048 ? ring : undefined
}

export function bucketFill(point: Point, objects: Map<string, CanvasObject>, zoom = 1, background = '#f5cc79') {
  const region = enclosedRegion(point, objects, zoom)
  if (!region) return
  const bounds = boundsOfPoints(region)
  const item: CanvasObject = {
    id: requestId(), kind: 'line', ...bounds, color: 'transparent', closed: true, stroke: .5,
    points: region.map(point => [point.x - bounds.x, point.y - bounds.y]),
    style: { background, fill: 'solid', roughness: 0 },
  }
  const existing = [...objects.values()].find(object => object.kind === 'line' && object.closed &&
    object.color === 'transparent' && object.points && contains(object.points.map(([x, y]) => {
      const bounds = worldBounds(object, objects)
      return { x: bounds.x + x, y: bounds.y + y }
    }), point))
  if (existing) return existing.locked ? undefined : { ...existing, style: { ...existing.style, background } }
  // Fill behind its vector boundaries but above an HTML preview in the
  // legacy layer ordering. Existing explicit layers retain their rank.
  const boundaries = [...objects.values()].filter(object => outline(object, objects).length)
  const lowest = Math.min(...boundaries.map(object => object.layer ?? 0), 0)
  return placeInFrame({ ...item, layer: lowest }, objects, point)
}

import type { Bounds, Camera, CanvasObject, Point } from './model'

export const origin: Camera = { x: 0, y: 0, zoom: 1 }

export function clampZoom(zoom: number) {
  return Math.max(0.00005, Math.min(30, zoom))
}

export function formatZoom(zoom: number) {
  const percent = zoom * 100
  return (percent >= 1 ? Math.round(percent) : Number(percent.toPrecision(2))) + '%'
}

export function worldPoint(point: Point, camera: Camera): Point {
  return { x: camera.x + point.x / camera.zoom, y: camera.y + point.y / camera.zoom }
}

export function screenPoint(point: Point, camera: Camera): Point {
  return { x: (point.x - camera.x) * camera.zoom, y: (point.y - camera.y) * camera.zoom }
}

export function zoomAt(camera: Camera, factor: number, point: Point): Camera {
  const anchor = worldPoint(point, camera)
  const zoom = clampZoom(camera.zoom * factor)
  return { x: anchor.x - point.x / zoom, y: anchor.y - point.y / zoom, zoom }
}

export function rectFrom(a: Point, b: Point): Bounds {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }
}

export function worldBounds(object: CanvasObject, objects: Map<string, CanvasObject>): Bounds {
  let { x, y } = object
  let next = object.anchor ?? object.frame
  if (!next) return { x, y, w: object.w, h: object.h }
  const seen = new Set([object.id])
  while (next && !seen.has(next)) {
    seen.add(next)
    const anchor = objects.get(next)
    if (!anchor) break
    x += anchor.x
    y += anchor.y
    next = anchor.anchor ?? anchor.frame
  }
  return { x, y, w: object.w, h: object.h }
}

export function center(bounds: Bounds): Point {
  return { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 }
}

export function rotatePoint(point: Point, origin: Point, angle: number): Point {
  const dx = point.x - origin.x
  const dy = point.y - origin.y
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  return { x: origin.x + dx * cos - dy * sin, y: origin.y + dx * sin + dy * cos }
}

export function transformedPoint(point: Point, bounds: Bounds, object: CanvasObject): Point {
  const mid = center(bounds)
  return rotatePoint({
    x: object.flip_x ? 2 * mid.x - point.x : point.x,
    y: object.flip_y ? 2 * mid.y - point.y : point.y,
  }, mid, object.angle ?? 0)
}

export function boundsOfPoints(points: Point[]): Bounds {
  const x = Math.min(...points.map(point => point.x))
  const y = Math.min(...points.map(point => point.y))
  return { x, y, w: Math.max(...points.map(point => point.x)) - x, h: Math.max(...points.map(point => point.y)) - y }
}

// Distance from the center relative to the outline grown by `gap`: 1 is on it.
function portFactor(bounds: Bounds, target: Point, object: CanvasObject, gap = 0) {
  const mid = center(bounds)
  const local = rotatePoint(target, mid, -(object.angle ?? 0))
  const halfW = Math.max(bounds.w / 2, 1)
  const halfH = Math.max(bounds.h / 2, 1)
  const dx = Math.abs(local.x - mid.x)
  const dy = Math.abs(local.y - mid.y)
  if (object.kind === 'diamond') return (dx / halfW + dy / halfH) / (1 + gap * Math.hypot(1 / halfW, 1 / halfH))
  const x = dx / (halfW + gap)
  const y = dy / (halfH + gap)
  return object.kind === 'ellipse' ? Math.hypot(x, y) : Math.max(x, y)
}

function port(bounds: Bounds, target: Point, object: CanvasObject, gap = 0): Point {
  const mid = center(bounds)
  const factor = portFactor(bounds, target, object, gap)
  return factor ? { x: mid.x + (target.x - mid.x) / factor, y: mid.y + (target.y - mid.y) / factor } : mid
}

// Leave air between a docked end and the outline. Close to the other end the
// gap shrinks, so a short edge never turns around.
function spacedPort(bounds: Bounds, aim: Point, object: CanvasObject, gap: number, edge: Point, opposite: Point): Point {
  const mid = center(bounds)
  const dx = opposite.x - edge.x
  const dy = opposite.y - edge.y
  if (dx * (edge.x - mid.x) + dy * (edge.y - mid.y) <= 0) return edge
  const spaced = port(bounds, aim, object, gap)
  const length = Math.hypot(spaced.x - edge.x, spaced.y - edge.y)
  const t = length ? Math.min(1, Math.hypot(dx, dy) / 4 / length) : 0
  return { x: edge.x + t * (spaced.x - edge.x), y: edge.y + t * (spaced.y - edge.y) }
}

function edgeGap(object: CanvasObject) {
  return (object.stroke ?? 2.5) / 2 + 5
}

export function canBend(object: CanvasObject) {
  return (object.kind === 'arrow' || object.kind === 'connection') && (object.points?.length ?? 2) <= 2 && object.style?.route !== 'elbow'
}

// How far the middle of a two-point edge sits from its chord. A positive bend
// lies clockwise from the direction of travel in screen coordinates.
export function lineBend(object: CanvasObject) {
  if (!canBend(object) || object.style?.route !== 'curved') return 0
  return (object.bend ?? 0) * (!!object.flip_x === !!object.flip_y ? 1 : -1)
}

function bowPoint(a: Point, b: Point, bend: number, t: number): Point {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = Math.hypot(dx, dy) || 1
  const offset = 4 * t * (1 - t) * bend
  return { x: a.x + t * dx - offset * dy / length, y: a.y + t * dy + offset * dx / length }
}

export function bendMiddle(a: Point, b: Point, bend: number) {
  return bowPoint(a, b, bend, .5)
}

export function bendAt(a: Point, b: Point, point: Point) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = Math.max(1, Math.hypot(dx, dy))
  return ((point.y - (a.y + b.y) / 2) * dx - (point.x - (a.x + b.x) / 2) * dy) / length
}

// Cut the curve between two centers where it leaves each object.
function bentEnds(a: Point, b: Point, bend: number, gap: number, start?: Dock, end?: Dock): [Point, Point] {
  function leaves(dock: Dock, room: number, reverse: boolean) {
    const at = (t: number) => bowPoint(a, b, bend, reverse ? 1 - t : t)
    for (let i = 1; i <= 64; i++) {
      if (portFactor(dock.bounds, at(i / 64), dock.object, room) < 1) continue
      let low = (i - 1) / 64
      let high = i / 64
      for (let n = 0; n < 16; n++) {
        const middle = (low + high) / 2
        if (portFactor(dock.bounds, at(middle), dock.object, room) < 1) low = middle
        else high = middle
      }
      return high
    }
    return 1
  }
  for (const room of [gap, 0]) {
    const first = start ? leaves(start, room, false) : 0
    const last = end ? 1 - leaves(end, room, true) : 1
    if (first < last) return [bowPoint(a, b, bend, first), bowPoint(a, b, bend, last)]
  }
  return [a, b]
}

type Dock = { object: CanvasObject, bounds: Bounds }

// Normalize a requested fixed port in the target's local coordinate system.
export function fixedPort(object: CanvasObject, point: Point, objects: Map<string, CanvasObject>): [number, number] {
  const bounds = worldBounds(object, objects)
  const local = rotatePoint(point, center(bounds), -(object.angle ?? 0))
  const x = Math.max(0, Math.min(1, (local.x - bounds.x) / Math.max(bounds.w, .0001)))
  const y = Math.max(0, Math.min(1, (local.y - bounds.y) / Math.max(bounds.h, .0001)))
  return [object.flip_x ? 1 - x : x, object.flip_y ? 1 - y : y]
}

function resolvedPort(object: CanvasObject, bounds: Bounds, port: [number, number]) {
  return transformedPoint({ x: bounds.x + bounds.w * port[0], y: bounds.y + bounds.h * port[1] }, bounds, object)
}

// Resolve the stored waypoints and live endpoint bindings in world space.
export function lineVertices(object: CanvasObject, bounds: Bounds, objects: Map<string, CanvasObject>): Point[] {
  const start = object.from ? objects.get(object.from) : undefined
  const end = object.to ? objects.get(object.to) : undefined
  const from = start ? worldBounds(start, objects) : undefined
  const to = end ? worldBounds(end, objects) : undefined
  const stored = object.points && object.points.length >= 2 ? object.points : [[0, 0], [bounds.w, bounds.h]]
  const points = stored.map(([x, y]) => transformedPoint({ x: bounds.x + x!, y: bounds.y + y! }, bounds, object))
  const [a, b] = [points[0]!, points.at(-1)!]
  const last = points.length - 1
  const fixedStart = from && start && object.from_port && resolvedPort(start, from, object.from_port)
  const fixedEnd = to && end && object.to_port && resolvedPort(end, to, object.to_port)
  const gap = edgeGap(object)
  const bend = lineBend(object)
  if (bend) {
    const tail = fixedStart || (from ? center(from) : a)
    const tip = fixedEnd || (to ? center(to) : b)
    return bentEnds(tail, tip, bend, gap,
      from && start && !fixedStart ? { object: start, bounds: from } : undefined,
      to && end && !fixedEnd ? { object: end, bounds: to } : undefined)
  }
  const startAim = last > 1 ? points[1]! : to ? center(to) : b
  const endAim = last > 1 ? points[last - 1]! : from ? center(from) : a
  const startEdge = from && start ? fixedStart || port(from, startAim, start) : a
  const endEdge = to && end ? fixedEnd || port(to, endAim, end) : b
  points[0] = from && start && !fixedStart ? spacedPort(from, startAim, start, gap, startEdge, last > 1 ? points[1]! : endEdge) : startEdge
  points[last] = to && end && !fixedEnd ? spacedPort(to, endAim, end, gap, endEdge, last > 1 ? points[last - 1]! : startEdge) : endEdge
  return points
}

export function lineEnds(object: CanvasObject, bounds: Bounds, objects: Map<string, CanvasObject>): [Point, Point] {
  const points = lineVertices(object, bounds, objects)
  return [points[0]!, points.at(-1)!]
}

const elbowClearance = 14

function elbowObstacles(object: CanvasObject, objects: Map<string, CanvasObject>) {
  return [...objects.values()].filter(item => item.id !== object.id && item.id !== object.from && item.id !== object.to &&
    bindable(item)).map(item => {
    const bounds = visibleBounds(item, objects)
    return { x: bounds.x - elbowClearance, y: bounds.y - elbowClearance,
      w: bounds.w + elbowClearance * 2, h: bounds.h + elbowClearance * 2 }
  })
}

function inside(point: Point, bounds: Bounds) {
  return point.x > bounds.x && point.x < bounds.x + bounds.w && point.y > bounds.y && point.y < bounds.y + bounds.h
}

function crosses(a: Point, b: Point, obstacle: Bounds) {
  if (a.x === b.x) {
    return a.x > obstacle.x && a.x < obstacle.x + obstacle.w &&
      Math.min(a.y, b.y) < obstacle.y + obstacle.h && Math.max(a.y, b.y) > obstacle.y
  }
  return a.y > obstacle.y && a.y < obstacle.y + obstacle.h &&
    Math.min(a.x, b.x) < obstacle.x + obstacle.w && Math.max(a.x, b.x) > obstacle.x
}

function compactRoute(points: Point[]) {
  const result: Point[] = []
  for (const point of points) {
    const previous = result.at(-1)
    const earlier = result.at(-2)
    if (previous?.x === point.x && previous.y === point.y) continue
    // Remove a redundant bend only when it lies between the neighboring
    // vertices. A reversal may be a fixed waypoint or a port stub.
    if (earlier && previous && (earlier.x === previous.x && previous.x === point.x &&
      (previous.y - earlier.y) * (point.y - previous.y) >= 0 ||
      earlier.y === previous.y && previous.y === point.y && (previous.x - earlier.x) * (point.x - previous.x) >= 0)) {
      result[result.length - 1] = point
    } else result.push(point)
  }
  return result
}

// The corridor candidates handle the usual diagram. If every short route
// is blocked, search the rectilinear intersection grid for a longer detour.
// Bound the search so a dense board cannot stall a pointer gesture.
function gridDetour(a: Point, b: Point, xs: number[], ys: number[], obstacles: Bounds[]) {
  const columns = [...new Set(xs)].sort((a, b) => a - b)
  const rows = [...new Set(ys)].sort((a, b) => a - b)
  const width = columns.length
  const size = width * rows.length
  if (size > 16384) return
  const indexOf = (point: Point) => rows.indexOf(point.y) * width + columns.indexOf(point.x)
  const pointAt = (index: number) => ({ x: columns[index % width]!, y: rows[Math.floor(index / width)]! })
  const start = indexOf(a)
  const finish = indexOf(b)
  const parents = new Int32Array(size).fill(-2)
  parents[start] = -1
  const queue = [start]
  for (let cursor = 0; cursor < queue.length && parents[finish] === -2; cursor++) {
    const current = queue[cursor]!
    const column = current % width
    const row = Math.floor(current / width)
    const neighbors = [column + 1 < width ? current + 1 : -1, column > 0 ? current - 1 : -1,
      row + 1 < rows.length ? current + width : -1, row > 0 ? current - width : -1]
    const first = pointAt(current)
    for (const next of neighbors) {
      if (next < 0 || parents[next] !== -2) continue
      const last = pointAt(next)
      if (obstacles.some(obstacle => inside(last, obstacle) || crosses(first, last, obstacle))) continue
      parents[next] = current
      queue.push(next)
    }
  }
  if (parents[finish] === -2) return
  const result = []
  for (let current = finish; current !== -1; current = parents[current]!) result.push(pointAt(current))
  return compactRoute(result.reverse())
}

function elbowBetween(a: Point, b: Point, all: Bounds[]) {
  const padding = Math.max(40, Math.min(512, Math.hypot(b.x - a.x, b.y - a.y)))
  const search = { x: Math.min(a.x, b.x) - padding, y: Math.min(a.y, b.y) - padding,
    w: Math.abs(a.x - b.x) + 2 * padding, h: Math.abs(a.y - b.y) + 2 * padding }
  const obstacles = all.filter(bounds => intersects(search, bounds) && !inside(a, bounds) && !inside(b, bounds))
  const xs = [(a.x + b.x) / 2, a.x, b.x, ...obstacles.flatMap(bounds => [bounds.x, bounds.x + bounds.w]).sort((a, b) => a - b)]
  const ys = [(a.y + b.y) / 2, a.y, b.y, ...obstacles.flatMap(bounds => [bounds.y, bounds.y + bounds.h]).sort((a, b) => a - b)]
  let best: Point[] | undefined
  let score = Infinity
  const consider = (candidate: Point[]) => {
    const route = compactRoute(candidate)
    let length = 0
    for (let i = 1; i < route.length; i++) {
      const start = route[i - 1]!
      const end = route[i]!
      if (obstacles.some(obstacle => crosses(start, end, obstacle))) return
      length += Math.abs(start.x - end.x) + Math.abs(start.y - end.y)
    }
    const cost = length + Math.max(0, route.length - 2) * 8
    if (cost < score) { score = cost; best = route }
  }
  // Try each unobstructed horizontal or vertical corridor first. The sorted
  // obstacle edges and strict improvement rule are deterministic across clients.
  if (a.x === b.x || a.y === b.y) consider([a, b])
  for (const x of xs) consider([a, { x, y: a.y }, { x, y: b.y }, b])
  for (const y of ys) consider([a, { x: a.x, y }, { x: b.x, y }, b])
  if (!best && obstacles.length) {
    // An additional bend can leave a narrow corridor before following the
    // outer boundary of a collection of obstacles.
    const extremesX = [Math.min(...xs), Math.max(...xs)]
    const extremesY = [Math.min(...ys), Math.max(...ys)]
    for (const x of extremesX) for (const y of extremesY) {
      consider([a, { x, y: a.y }, { x, y }, { x: b.x, y }, b])
      consider([a, { x: a.x, y }, { x, y }, { x, y: b.y }, b])
    }
  }
  return best ?? gridDetour(a, b, xs, ys, obstacles) ?? compactRoute([a, { x: xs[0]!, y: a.y }, { x: xs[0]!, y: b.y }, b])
}

function portStub(point: Point, target: CanvasObject | undefined, objects: Map<string, CanvasObject>) {
  if (!target) return point
  const bounds = worldBounds(target, objects)
  const mid = center(bounds)
  const dx = point.x - mid.x
  const dy = point.y - mid.y
  return Math.abs(dx) / Math.max(1, bounds.w) >= Math.abs(dy) / Math.max(1, bounds.h)
    ? { x: point.x + (dx >= 0 ? elbowClearance : -elbowClearance), y: point.y }
    : { x: point.x, y: point.y + (dy >= 0 ? elbowClearance : -elbowClearance) }
}

export type ElbowSegment = { a: Point, b: Point, span: number, fixed: boolean, stub?: boolean }

export function elbowSegments(object: CanvasObject, bounds: Bounds, objects: Map<string, CanvasObject>): ElbowSegment[] {
  if (object.style?.route !== 'elbow') return []
  const points = lineVertices(object, bounds, objects)
  const obstacles = elbowObstacles(object, objects)
  const from = object.from ? objects.get(object.from) : undefined
  const to = object.to ? objects.get(object.to) : undefined
  const first = points[0]!
  const last = points.at(-1)!
  const start = portStub(first, from, objects)
  const end = portStub(last, to, objects)
  const waypoints = [start, ...points.slice(1, -1), end]
  const result: ElbowSegment[] = []
  const append = (a: Point, b: Point, span: number, fixed: boolean, stub = false) => {
    if (a.x !== b.x || a.y !== b.y) result.push({ a, b, span, fixed, stub })
  }
  append(first, start, 0, false, true)
  for (let i = 1; i < waypoints.length; i++) {
    const a = waypoints[i - 1]!
    const b = waypoints[i]!
    const fixed = !!object.fixed_segments?.includes(i - 1) && (Math.abs(a.x - b.x) < 1e-7 || Math.abs(a.y - b.y) < 1e-7)
    const route = fixed ? [a, b] : elbowBetween(a, b, obstacles)
    for (let j = 1; j < route.length; j++) append(route[j - 1]!, route[j]!, i - 1, fixed)
  }
  append(end, last, waypoints.length - 2, false, true)
  return result
}

export function segmentAt(point: Point, segments: ElbowSegment[], tolerance: number) {
  let nearest: ElbowSegment | undefined
  let gap = tolerance
  for (const segment of segments) {
    if (segment.stub) continue
    const { a, b } = segment
    const dx = b.x - a.x
    const dy = b.y - a.y
    const length = dx * dx + dy * dy
    if (!length) continue
    const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / length))
    const distance = Math.hypot(point.x - a.x - t * dx, point.y - a.y - t * dy)
    if (distance < gap) { nearest = segment; gap = distance }
  }
  return nearest
}

// Render, hit testing, labels and capture use the same resolved polyline.
export function lineRoute(object: CanvasObject, bounds: Bounds, objects: Map<string, CanvasObject>): Point[] {
  const points = lineVertices(object, bounds, objects)
  if (object.style?.route === 'elbow') {
    const segments = elbowSegments(object, bounds, objects)
    return segments.length ? [segments[0]!.a, ...segments.map(segment => segment.b)] : [points[0]!, points.at(-1)!]
  }
  const bend = lineBend(object)
  if (bend) return Array.from({ length: 25 }, (_, i) => bowPoint(points[0]!, points[1]!, bend, i / 24))
  if (object.style?.route !== 'curved' || points.length < 3) return points
  const result = [points[0]!]
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!
    const next = points[i + 1]!
    const stop = i === points.length - 2 ? next : { x: (p.x + next.x) / 2, y: (p.y + next.y) / 2 }
    const start = result.at(-1)!
    for (let n = 1; n <= 12; n++) {
      const t = n / 12
      const u = 1 - t
      result.push({ x: u * u * start.x + 2 * u * t * p.x + t * t * stop.x,
        y: u * u * start.y + 2 * u * t * p.y + t * t * stop.y })
    }
  }
  return result
}

export function routePosition(points: Point[], position = .5) {
  const lengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index]!.x, point.y - points[index]!.y))
  let remaining = lengths.reduce((sum, length) => sum + length, 0) * position
  for (let i = 0; i < lengths.length; i++) {
    const length = lengths[i]!
    if (remaining <= length && length > 0) {
      const a = points[i]!
      const b = points[i + 1]!
      const t = remaining / length
      return { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) }
    }
    remaining -= length
  }
  return points.at(-1)!
}

export function labelBounds(object: CanvasObject, objects: Map<string, CanvasObject>): Bounds {
  const bounds = worldBounds(object, objects)
  if (object.kind === 'ellipse' && object.pie) {
    const sweep = object.pie.end - object.pie.start
    const magnitude = Math.abs(sweep)
    if (magnitude > .001 && magnitude < 2 * Math.PI) {
      const angle = object.pie.start + sweep / 2
      const radius = 4 * Math.sin(magnitude / 2) / (3 * magnitude)
      const position = transformedPoint({
        x: bounds.x + bounds.w / 2 + radius * bounds.w / 2 * Math.cos(angle),
        y: bounds.y + bounds.h / 2 + radius * bounds.h / 2 * Math.sin(angle),
      }, bounds, object)
      const fraction = Math.max(.12, Math.min(.65, Math.sin(Math.min(Math.PI, magnitude) / 2) * .75))
      const w = bounds.w * fraction
      const h = bounds.h * fraction
      return { x: position.x - w / 2, y: position.y - h / 2, w, h }
    }
  }
  if (!line(object)) return bounds
  const points = lineRoute(object, bounds, objects)
  const position = object.style?.label_position ?? .5
  const center = routePosition(points, position)
  const a = routePosition(points, Math.max(0, position - .001))
  const b = routePosition(points, Math.min(1, position + .001))
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = Math.hypot(dx, dy) || 1
  const side = dx >= 0 ? 1 : -1
  const offset = 24 + (object.stroke ?? 2.5) / 2
  return { x: center.x + side * dy / length * offset - 100,
    y: center.y - side * dx / length * offset - 24, w: 200, h: 48 }
}

export function routeFraction(points: Point[], target: Point) {
  let passed = 0
  let nearest = Infinity
  let position = 0
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!
    const b = points[i]!
    const dx = b.x - a.x
    const dy = b.y - a.y
    const length = Math.hypot(dx, dy)
    if (!length) continue
    const t = Math.max(0, Math.min(1, ((target.x - a.x) * dx + (target.y - a.y) * dy) / (length * length)))
    const gap = Math.hypot(target.x - a.x - t * dx, target.y - a.y - t * dy)
    if (gap < nearest) {
      nearest = gap
      position = passed + length * t
    }
    passed += length
  }
  return passed ? position / passed : .5
}

export function line(object: CanvasObject) {
  return object.kind === 'line' || object.kind === 'arrow' || object.kind === 'connection'
}

export function visibleBounds(object: CanvasObject, objects: Map<string, CanvasObject>) {
  const bounds = worldBounds(object, objects)
  if (line(object)) return boundsOfPoints(lineRoute(object, bounds, objects))
  if (!object.angle) return bounds
  const mid = center(bounds)
  const corners = [{ x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.w, y: bounds.y },
    { x: bounds.x + bounds.w, y: bounds.y + bounds.h }, { x: bounds.x, y: bounds.y + bounds.h }]
  return boundsOfPoints(corners.map(point => rotatePoint(point, mid, object.angle!)))
}

type Layered = Pick<CanvasObject, 'layer'> & Partial<Pick<CanvasObject, 'kind' | 'closed' | 'color'>>
export function layerOrder(a: Layered, b: Layered) {
  const paint = (object: Layered) => object.kind === 'line' && object.closed && object.color === 'transparent'
  return (a.layer ?? 0) - (b.layer ?? 0) || Number(!!paint(b)) - Number(!!paint(a))
}

export function clippingFrame(object: CanvasObject, objects: Map<string, CanvasObject>) {
  if (object.kind === 'thread' || object.kind === 'connection' || object.from || object.to) return
  let parent = object.anchor ?? object.frame
  if (!parent) return
  const seen = new Set([object.id])
  while (parent && !seen.has(parent)) {
    const item = objects.get(parent)
    if (!item) return
    if (item.kind === 'frame') return item
    seen.add(parent)
    parent = item.anchor ?? item.frame
  }
}

export function clippedBounds(object: CanvasObject, objects: Map<string, CanvasObject>): Bounds | undefined {
  const bounds = visibleBounds(object, objects)
  const frame = clippingFrame(object, objects)
  if (!frame) return bounds
  if (!intersects(frame, bounds)) return
  const x = Math.max(bounds.x, frame.x)
  const y = Math.max(bounds.y, frame.y)
  return { x, y, w: Math.min(bounds.x + bounds.w, frame.x + frame.w) - x,
    h: Math.min(bounds.y + bounds.h, frame.y + frame.h) - y }
}

export function frameClipPath(bounds: Bounds, frame?: Bounds, object?: CanvasObject) {
  if (!frame) return
  const left = frame.x - bounds.x
  const top = frame.y - bounds.y
  const right = left + frame.w
  const bottom = top + frame.h
  const transform = object && !line(object) && (object.angle || object.flip_x || object.flip_y)
  if (!transform && left <= 0 && top <= 0 && right >= bounds.w && bottom >= bounds.h) return
  if (transform) {
    // The CSS clip is applied in the object's coordinate system. Invert the
    // object's transform so the clipped edges stay aligned with the frame.
    const mid = { x: bounds.w / 2, y: bounds.h / 2 }
    const corners = [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }]
    const local = corners.map(point => {
      const rotated = rotatePoint(point, mid, -(object.angle ?? 0))
      return { x: object.flip_x ? bounds.w - rotated.x : rotated.x, y: object.flip_y ? bounds.h - rotated.y : rotated.y }
    })
    return `polygon(${local.map(point => `${point.x}px ${point.y}px`).join(', ')})`
  }
  return `polygon(${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px)`
}

const bindableKinds: ReadonlySet<CanvasObject['kind']> = new Set(['artifact', 'canvas', 'image', 'embed', 'note', 'text', 'rect', 'ellipse', 'diamond', 'draw'])

export function bindable(object: CanvasObject) {
  return bindableKinds.has(object.kind)
}

// Find the object an edge should dock to. The smallest shape wins so a shape
// drawn on an artifact takes priority over the artifact under it. For arrows,
// bind cards only near their borders so an arrow can point at a preview detail.
export function bindTarget(point: Point, objects: Map<string, CanvasObject>, margin: number, kind: 'arrow' | 'connection', exclude: ReadonlySet<string> = new Set()) {
  let best: CanvasObject | undefined
  let area = Infinity
  for (const object of objects.values()) {
    if (!bindable(object) || exclude.has(object.id)) continue
    const bounds = clippedBounds(object, objects)
    if (!bounds) continue
    if (!intersects(bounds, { x: point.x - margin, y: point.y - margin, w: margin * 2, h: margin * 2 })) continue
    const localBounds = worldBounds(object, objects)
    const mid = center(localBounds)
    const local = rotatePoint(point, mid, -(object.angle ?? 0))
    const dx = Math.abs(local.x - mid.x) / Math.max(localBounds.w / 2 + margin, 1)
    const dy = Math.abs(local.y - mid.y) / Math.max(localBounds.h / 2 + margin, 1)
    let inside = object.kind === 'ellipse' ? Math.hypot(dx, dy) <= 1 : object.kind === 'diamond' ? dx + dy <= 1 : dx <= 1 && dy <= 1
    if (inside && kind === 'arrow' && (object.kind === 'artifact' || object.kind === 'canvas' || object.kind === 'image')) {
      const band = margin * 2.5
      inside = Math.abs(point.x - mid.x) >= bounds.w / 2 - band || Math.abs(point.y - mid.y) >= bounds.h / 2 - band
    }
    const size = bounds.w * bounds.h
    if (inside && size <= area) {
      best = object
      area = size
    }
  }
  return best
}

export function intersects(a: Bounds, b: Bounds) {
  return a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y
}

export function fitCamera(bounds: Bounds[], width: number, height: number, padding?: { x: number, y: number }): Camera {
  if (!bounds.length || width < 1 || height < 1) return origin
  const left = Math.min(...bounds.map(item => item.x))
  const top = Math.min(...bounds.map(item => item.y))
  const right = Math.max(...bounds.map(item => item.x + item.w))
  const bottom = Math.max(...bounds.map(item => item.y + item.h))
  const pad = Math.min(176, width / 3, height / 3)
  const zoom = clampZoom(Math.min(1, (width - (padding?.x ?? pad)) / Math.max(1, right - left), (height - (padding?.y ?? pad)) / Math.max(1, bottom - top)))
  return { x: (left + right - width / zoom) / 2, y: (top + bottom - height / zoom) / 2, zoom }
}

export function dependentIds(objects: CanvasObject[], ids: string[]) {
  const removed = new Set(ids)
  let added = true
  while (added) {
    added = false
    for (const object of objects) {
      if (removed.has(object.id)) continue
      if ([object.anchor, object.frame, ...(object.kind === 'connection' ? [object.from, object.to] : [])].some(id => id && removed.has(id))) {
        removed.add(object.id)
        added = true
      }
    }
  }
  return [...removed]
}

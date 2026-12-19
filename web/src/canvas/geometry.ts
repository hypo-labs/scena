import type { Bounds, Camera, CanvasObject, Point } from './model'

export const origin: Camera = { x: 0, y: 0, zoom: 1 }

export function clampZoom(zoom: number) {
  return Math.max(0.05, Math.min(30, zoom))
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

function port(bounds: Bounds, target: Point, object: CanvasObject): Point {
  const mid = center(bounds)
  const local = rotatePoint(target, mid, -(object.angle ?? 0))
  const dx = local.x - mid.x
  const dy = local.y - mid.y
  const x = Math.abs(dx / Math.max(bounds.w / 2, 1))
  const y = Math.abs(dy / Math.max(bounds.h / 2, 1))
  const factor = object.kind === 'ellipse' ? Math.hypot(x, y) : object.kind === 'diamond' ? x + y : Math.max(x, y)
  const point = factor ? { x: mid.x + dx / factor, y: mid.y + dy / factor } : mid
  return rotatePoint(point, mid, object.angle ?? 0)
}

// Normalize a requested fixed port in the target's local coordinate system.
export function fixedPort(object: CanvasObject, point: Point, objects: Map<string, CanvasObject>): [number, number] {
  const bounds = worldBounds(object, objects)
  const position = port(bounds, point, object)
  const local = rotatePoint(position, center(bounds), -(object.angle ?? 0))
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
  if (from && start) points[0] = object.from_port ? resolvedPort(start, from, object.from_port) : port(from, points.length > 2 ? points[1]! : to ? center(to) : b, start)
  if (to && end) points[points.length - 1] = object.to_port ? resolvedPort(end, to, object.to_port) : port(to, points.length > 2 ? points.at(-2)! : from ? center(from) : a, end)
  return points
}

export function lineEnds(object: CanvasObject, bounds: Bounds, objects: Map<string, CanvasObject>): [Point, Point] {
  const points = lineVertices(object, bounds, objects)
  return [points[0]!, points.at(-1)!]
}

// Render, hit testing, labels and capture use the same resolved polyline.
export function lineRoute(object: CanvasObject, bounds: Bounds, objects: Map<string, CanvasObject>): Point[] {
  const points = lineVertices(object, bounds, objects)
  if (object.style?.route === 'elbow') {
    return points.flatMap((point, index) => {
      if (!index) return [point]
      const previous = points[index - 1]!
      if (point.x === previous.x || point.y === previous.y) return [point]
      const middle = (point.x + previous.x) / 2
      return [{ x: middle, y: previous.y }, { x: middle, y: point.y }, point]
    })
  }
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

export function frameClipPath(bounds: Bounds, frame?: Bounds) {
  if (!frame || bounds.x >= frame.x && bounds.y >= frame.y &&
    bounds.x + bounds.w <= frame.x + frame.w && bounds.y + bounds.h <= frame.y + frame.h) return
  const left = frame.x - bounds.x
  const top = frame.y - bounds.y
  const right = left + frame.w
  const bottom = top + frame.h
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

export function fitCamera(bounds: Bounds[], width: number, height: number): Camera {
  if (!bounds.length || width < 1 || height < 1) return origin
  const left = Math.min(...bounds.map(item => item.x))
  const top = Math.min(...bounds.map(item => item.y))
  const right = Math.max(...bounds.map(item => item.x + item.w))
  const bottom = Math.max(...bounds.map(item => item.y + item.h))
  const pad = Math.min(176, width / 3, height / 3)
  const zoom = clampZoom(Math.min(1, (width - pad) / Math.max(1, right - left), (height - pad) / Math.max(1, bottom - top)))
  return { x: (left + right - width / zoom) / 2, y: (top + bottom - height / zoom) / 2, zoom }
}

export function dependentIds(objects: CanvasObject[], ids: string[]) {
  const removed = new Set(ids)
  let added = true
  while (added) {
    added = false
    for (const object of objects) {
      if (removed.has(object.id)) continue
      if ([object.anchor, object.frame, object.from, object.to].some(id => id && removed.has(id))) {
        removed.add(object.id)
        added = true
      }
    }
  }
  return [...removed]
}

import type { Bounds, Camera, CanvasObject, Point } from './model'

export const origin: Camera = { x: 0, y: 0, zoom: 1 }

export function clampZoom(zoom: number) {
  return Math.max(0.05, Math.min(4, zoom))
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

function center(bounds: Bounds): Point {
  return { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 }
}

function port(bounds: Bounds, target: Point, kind?: CanvasObject['kind']): Point {
  const mid = center(bounds)
  const dx = target.x - mid.x
  const dy = target.y - mid.y
  const xRadius = Math.max(bounds.w / 2, 1)
  const yRadius = Math.max(bounds.h / 2, 1)
  const x = Math.abs(dx / xRadius)
  const y = Math.abs(dy / yRadius)
  const factor = kind === 'ellipse' ? Math.hypot(x, y) : kind === 'diamond' ? x + y : Math.max(x, y)
  return factor ? { x: mid.x + dx / factor, y: mid.y + dy / factor } : mid
}

export function lineEnds(object: CanvasObject, bounds: Bounds, objects: Map<string, CanvasObject>): [Point, Point] {
  const start = object.from ? objects.get(object.from) : undefined
  const end = object.to ? objects.get(object.to) : undefined
  const from = start ? worldBounds(start, objects) : undefined
  const to = end ? worldBounds(end, objects) : undefined
  const [a, b] = object.points ?? []
  const fixedA = { x: bounds.x + (a?.[0] ?? 0), y: bounds.y + (a?.[1] ?? 0) }
  const fixedB = { x: bounds.x + (b?.[0] ?? bounds.w), y: bounds.y + (b?.[1] ?? bounds.h) }
  const startPoint = from ? port(from, to ? center(to) : fixedB, start?.kind) : fixedA
  const endPoint = to ? port(to, from ? center(from) : fixedA, end?.kind) : fixedB
  return [startPoint, endPoint]
}

export function line(object: CanvasObject) {
  return object.kind === 'line' || object.kind === 'arrow' || object.kind === 'connection'
}

export function visibleBounds(object: CanvasObject, objects: Map<string, CanvasObject>) {
  const bounds = worldBounds(object, objects)
  return line(object) ? rectFrom(...lineEnds(object, bounds, objects)) : bounds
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

const bindableKinds: ReadonlySet<CanvasObject['kind']> = new Set(['artifact', 'canvas', 'image', 'note', 'text', 'rect', 'ellipse', 'diamond', 'draw'])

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
    const mid = center(bounds)
    const dx = Math.abs(point.x - mid.x) / Math.max(bounds.w / 2 + margin, 1)
    const dy = Math.abs(point.y - mid.y) / Math.max(bounds.h / 2 + margin, 1)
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

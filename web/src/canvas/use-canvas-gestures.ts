import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { requestId } from '../request-id'
import { bendAt, bendMiddle, bindTarget, boundsOfPoints, canBend, center, clampZoom, clippedBounds, elbowSegments, fixedPort, intersects, line, lineBend, lineRoute, lineVertices, rectFrom, rotatePoint, routeFraction, segmentAt, visibleBounds, worldBounds, worldPoint } from './geometry'
import type { ElbowSegment } from './geometry'
import { sameObject, type Bounds, type Camera, type CanvasObject, type Point } from './model'
import { containerId, duplicateSelection, frameContents, frameResizeDraft, movingObjects, placeInFrame, reparentMoved, resizeMembership, selectionUnit } from './structure'
import type { Tool } from './tools'
import { recognizeShape } from './recognize-shape'
import { bucketFill } from './bucket-fill'
import type { ViewPreferences } from './canvas-navigation-tools'
import { canRotate, resizeSelection, rotateSelection, transformBounds, transformRoots } from './transforms'

export type Attachment = { id: string, point: Point, revision?: string }
const inkTools = ['draw', 'auto-shape', 'rect', 'ellipse', 'diamond', 'line', 'arrow', 'connection', 'frame'] as const
type InkTool = typeof inkTools[number]

export function isInkTool(tool: Tool): tool is InkTool {
  return inkTools.some(kind => kind === tool)
}

type Gesture = {
  pointer: number
  pointerType: string
  start: Point
  screenStart: Point
  moved: boolean
} & (
  | { kind: 'pan', camera: Camera, tap?: { kind: 'blank' } | { kind: 'pin', id: string } }
  | { kind: 'move', ties?: Tie[], docked?: Partial<Record<Axis, Tie>>, objects: CanvasObject[], target: string, selected?: string[], duplicate?: ReturnType<typeof duplicateSelection>, cycleFrom?: string }
  | { kind: 'move-pin', object: CanvasObject }
  | { kind: 'transform-selection', objects: CanvasObject[], bounds: Bounds, direction: string, rotate: boolean }
  | { kind: 'pick', target: string, selected?: string[], cycleFrom?: string }
  | { kind: 'resize', object: CanvasObject, direction: string }
  | { kind: 'endpoint', object: CanvasObject, end: 'start' | 'end' }
  | { kind: 'elbow-segment', object: CanvasObject, segment: ElbowSegment, handle?: boolean }
  | { kind: 'vertex', object: CanvasObject, index: number, insert: boolean, indices: number[] }
  | { kind: 'bend', object: CanvasObject }
  | { kind: 'label-position', object: CanvasObject }
  | { kind: 'rotate', object: CanvasObject, center: Point }
  | { kind: 'pie-angle', object: CanvasObject, end: 'start' | 'end' }
  | { kind: 'bucket' }
  | { kind: 'marquee', existing: string[] }
  | { kind: 'lasso', existing: string[], points: Point[] }
  | { kind: 'add-text', tool: 'note' | 'text', attachment?: Attachment }
  | { kind: 'add-thread', object?: CanvasObject }
  | { kind: 'connection-click', from?: string, to?: string }
  | { kind: 'ink', tool: InkTool, id: string, points: Point[], pressures?: number[], from?: string, to?: string, fromPort?: [number, number], toPort?: [number, number], attachment?: Attachment }
  | { kind: 'erase', ids: Set<string>, point: Point }
)

type GestureOptions = {
  camera: Camera
  snapSettings: ViewPreferences
  bucketColor?: string
  setCamera: (camera: Camera) => void
  objects: Map<string, CanvasObject>
  selection: string[]
  setSelection: (selection: string[]) => void
  tool: Tool
  canEdit: boolean
  canComment: boolean
  space: boolean
  panWithFinger: boolean
  addText: (kind: 'note' | 'text', point: Point, attachment?: Attachment, size?: Pick<Bounds, 'w' | 'h'>) => void
  addThread: (point: Point, object?: CanvasObject) => void
  moveThread: (object: CanvasObject, position: Point) => void
  commit: (objects: CanvasObject[]) => void
  erase: (ids: string[]) => void
  cursor: (point?: Point) => void
  interrupt: () => void
  revision: (id: string) => string | undefined
  conflict: () => void
  notice: (message: string) => void
  activate: (object: CanvasObject, caret?: number) => void
}

const defaultShape = { w: 160, h: 100 }

function bindsEnds(kind: CanvasObject['kind'] | Tool): kind is 'arrow' | 'connection' {
  return kind === 'arrow' || kind === 'connection'
}

// Rebuild a line after one end moves. Bound ends keep their target and are
// drawn against it, so the stored point is only the fallback position.
function withVertices(object: CanvasObject, points: Point[], objects: Map<string, CanvasObject>, from = object.from, to = object.to): CanvasObject {
  const bounds = worldBounds(object, objects)
  const box = boundsOfPoints(points)
  const frame = from || to ? undefined : object.frame
  const offset = frame || object.anchor ? { x: bounds.x - object.x, y: bounds.y - object.y } : { x: 0, y: 0 }
  const bend = points.length === 2 ? lineBend(object) || undefined : undefined
  const fixedSegments = object.fixed_segments?.filter(index => index > 0 && index < points.length - 2 &&
    (Math.abs(points[index]!.x - points[index + 1]!.x) < 1e-7 || Math.abs(points[index]!.y - points[index + 1]!.y) < 1e-7))
  return { ...object, from, to, frame, ...box, fixed_segments: fixedSegments?.length ? fixedSegments : undefined, x: box.x - offset.x, y: box.y - offset.y,
    angle: undefined, flip_x: undefined, flip_y: undefined, bend,
    points: points.map(point => [point.x - box.x, point.y - box.y]) }
}

export function moveEnd(object: CanvasObject, end: 'start' | 'end', point: Point, target: string | undefined, objects: Map<string, CanvasObject>, fixed = false): CanvasObject {
  const points = lineVertices(object, worldBounds(object, objects), objects)
  points[end === 'start' ? 0 : points.length - 1] = point
  const from = end === 'start' ? target : object.from
  const to = end === 'end' ? target : object.to
  // Explicit assignment clears an unbound endpoint.
  const bound = target && objects.get(target)
  const position = bound && fixed ? fixedPort(bound, point, objects) : undefined
  return withVertices({ ...object, from, to,
    from_port: end === 'start' ? position : object.from_port,
    to_port: end === 'end' ? position : object.to_port,
  }, points, objects, from, to)
}

export function moveElbowSegment(object: CanvasObject, segment: ElbowSegment, delta: Point, objects: Map<string, CanvasObject>) {
  const points = lineVertices(object, worldBounds(object, objects), objects)
  const vertical = Math.abs(segment.a.x - segment.b.x) < 1e-7
  const shift = (point: Point) => ({ x: point.x + (vertical ? delta.x : 0), y: point.y + (vertical ? 0 : delta.y) })
  const moved = [shift(segment.a), shift(segment.b)]
  if (segment.fixed) {
    points.splice(segment.span, 2, ...moved)
    return withVertices(object, points, objects)
  }
  if (points.length > 2046) return object
  const index = segment.span + 1
  points.splice(index, 0, ...moved)
  const fixed_segments = [...(object.fixed_segments ?? []).filter(span => span !== segment.span)
    .map(span => span >= index ? span + 2 : span), index].sort((a, b) => a - b)
  return withVertices({ ...object, fixed_segments }, points, objects)
}

function withoutVertices(object: CanvasObject, points: Point[], indices: number[], objects: Map<string, CanvasObject>) {
  const kept = points.map((_, index) => index).filter(index => !indices.includes(index))
  const fixed_segments = object.fixed_segments?.flatMap(index => {
    const next = kept.indexOf(index)
    return next > 0 && next < kept.length - 2 && kept[next + 1] === index + 1 ? [next] : []
  })
  return withVertices({ ...object, fixed_segments }, kept.map(index => points[index]!), objects)
}

function moveVertex(active: Extract<Gesture, { kind: 'vertex' }>, point: Point, objects: Map<string, CanvasObject>) {
  const points = lineVertices(active.object, worldBounds(active.object, objects), objects)
  if (active.insert) {
    points.splice(active.index, 0, point)
    const fixed_segments = active.object.fixed_segments?.filter(index => index !== active.index - 1)
      .map(index => index >= active.index ? index + 1 : index)
    return withVertices({ ...active.object, fixed_segments }, points, objects)
  }
  else {
    const dx = point.x - active.start.x
    const dy = point.y - active.start.y
    for (const index of active.indices) {
      const vertex = points[index]
      if (vertex) points[index] = { x: vertex.x + dx, y: vertex.y + dy }
    }
  }
  return withVertices(active.object, points, objects)
}

// Bend a two-point edge so its middle follows the pointer. Docked ends slide
// along their objects as the curve changes, so settle on the final chord.
export function bendLine(object: CanvasObject, delta: Point, objects: Map<string, CanvasObject>, zoom: number): CanvasObject {
  const bounds = worldBounds(object, objects)
  const ends = (item: CanvasObject) => {
    const points = lineVertices(item, bounds, objects)
    return [points[0]!, points.at(-1)!] as const
  }
  const middle = bendMiddle(...ends(object), lineBend(object))
  const point = { x: middle.x + delta.x, y: middle.y + delta.y }
  const mirror = !!object.flip_x === !!object.flip_y ? 1 : -1
  let bend = lineBend(object)
  let next = object
  for (let i = 0; i < 16; i++) {
    // Move halfway each time. The ends slide with the curve, so a full step overshoots.
    bend = (bend + bendAt(...ends(next), point)) / 2
    next = { ...object, bend: bend * mirror, style: { ...object.style, route: 'curved' } }
  }
  // Nearly straight is straight.
  return Math.abs(bend) * zoom < 5 ? { ...object, bend: undefined, style: { ...object.style, route: 'straight' } } : next
}

function moveLabel(object: CanvasObject, point: Point, objects: Map<string, CanvasObject>) {
  const label_position = routeFraction(lineRoute(object, worldBounds(object, objects), objects), point)
  return { ...object, style: { ...object.style, label_position } }
}

function localPoint(event: ReactPointerEvent<HTMLElement>): Point {
  const bounds = event.currentTarget.getBoundingClientRect()
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
}

function constrain(active: Gesture, end: Point, shift: boolean) {
  if (!shift || active.kind !== 'ink') return end
  const start = lineTool(active.tool) ? active.points.at(-1) ?? active.start : active.start
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (['rect', 'ellipse', 'diamond'].includes(active.tool)) {
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    return { x: active.start.x + (dx < 0 ? -side : side), y: active.start.y + (dy < 0 ? -side : side) }
  }
  if (active.tool !== 'line' && active.tool !== 'arrow') return end
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  const length = Math.hypot(dx, dy)
  return { x: start.x + length * Math.cos(angle), y: start.y + length * Math.sin(angle) }
}

function freehand(tool: InkTool): tool is 'draw' | 'auto-shape' { return tool === 'draw' || tool === 'auto-shape' }

function lineTool(tool: InkTool): tool is 'line' | 'arrow' { return tool === 'line' || tool === 'arrow' }

function mark(gesture: Extract<Gesture, { kind: 'ink' }>, end: Point, to?: string, attach = false, fromCenter = false): CanvasObject {
  const { id, start, from, tool, attachment } = gesture
  const bounds = rectFrom(fromCenter ? { x: start.x * 2 - end.x, y: start.y * 2 - end.y } : start, end)
  if (tool === 'frame') return { id, kind: tool, ...bounds, w: Math.max(48, bounds.w), h: Math.max(40, bounds.h), text: 'Frame' }
  const xOffset = attach && attachment && tool !== 'arrow' && tool !== 'connection' ? attachment.point.x : 0
  const yOffset = attach && attachment && tool !== 'arrow' && tool !== 'connection' ? attachment.point.y : 0
  const anchor = attach && tool !== 'arrow' && tool !== 'connection' ? attachment?.id : undefined
  const revision = attach ? attachment?.revision : undefined
  if (freehand(tool)) {
    const points = gesture.points.length ? gesture.points : [start]
    const x = Math.min(...points.map(point => point.x)) - 3
    const y = Math.min(...points.map(point => point.y)) - 3
    const w = Math.max(...points.map(point => point.x)) - x + 3
    const h = Math.max(...points.map(point => point.y)) - y + 3
    return { id, kind: 'draw', x: x - xOffset, y: y - yOffset, w, h, anchor, revision, points: points.map(point => [point.x - x, point.y - y]), pressures: gesture.pressures }
  }
  if (tool === 'rect' || tool === 'ellipse' || tool === 'diamond') {
    return { id, kind: tool, ...bounds, x: bounds.x - xOffset, y: bounds.y - yOffset, anchor, revision }
  }
  const points = lineTool(tool) ? [...gesture.points] : [start]
  if (points.length < 2 || distance(points.at(-1)!, end) > .001) points.push(end)
  const box = boundsOfPoints(points)
  return {
    id, kind: tool, ...box, x: box.x - xOffset, y: box.y - yOffset, anchor, from, to, revision, from_port: from ? gesture.fromPort : undefined, to_port: to ? gesture.toPort : undefined,
    points: points.map(point => [point.x - box.x, point.y - box.y]),
  }
}

function draftMove(gesture: Extract<Gesture, { kind: 'move' | 'resize' }>, end: Point, shift = false, alt = false) {
  let dx = end.x - gesture.start.x
  let dy = end.y - gesture.start.y
  if (gesture.kind === 'resize') {
    const { object } = gesture
    const local = rotatePoint({ x: dx, y: dy }, { x: 0, y: 0 }, -(object.angle ?? 0))
    dx = object.flip_x ? -local.x : local.x
    dy = object.flip_y ? -local.y : local.y
    const horizontal = gesture.direction.includes('w') ? -1 : gesture.direction.includes('e') ? 1 : 0
    const vertical = gesture.direction.includes('n') ? -1 : gesture.direction.includes('s') ? 1 : 0
    const minimum = object.kind === 'artifact' || object.kind === 'canvas' ? [180, 100] as const :
      object.kind === 'frame' ? [48, 40] as const : ['note', 'text', 'image'].includes(object.kind) ? [32, 28] as const : [4, 4] as const
    let w = Math.max(minimum[0], object.w + dx * horizontal * (alt ? 2 : 1))
    let h = Math.max(minimum[1], object.h + dy * vertical * (alt ? 2 : 1))
    if (shift && object.w > 0 && object.h > 0) {
      const scale = horizontal && !vertical ? w / object.w : vertical && !horizontal ? h / object.h :
        Math.abs(w / object.w - 1) > Math.abs(h / object.h - 1) ? w / object.w : h / object.h
      w = object.w * scale
      h = object.h * scale
    }
    const half = { x: (w - object.w) / 2, y: (h - object.h) / 2 }
    const centerDelta = alt ? { x: 0, y: 0 } : rotatePoint({
      x: (object.flip_x ? -half.x : half.x) * horizontal, y: (object.flip_y ? -half.y : half.y) * vertical,
    }, { x: 0, y: 0 }, object.angle ?? 0)
    return [{ ...object, x: object.x + centerDelta.x - half.x, y: object.y + centerDelta.y - half.y, w, h,
      points: object.points?.map(([x, y]) => [x * w / Math.max(object.w, .0001), y * h / Math.max(object.h, .0001)] as [number, number]) }]
  }
  if (shift) {
    if (Math.abs(dx) >= Math.abs(dy)) dy = 0
    else dx = 0
  }
  if (gesture.duplicate) {
    const copy = gesture.duplicate
    const ids = new Set(copy.objects.map(object => object.id))
    return copy.objects.map(object => {
      const parent = containerId(object)
      return parent && ids.has(parent) ? object : { ...object, x: object.x + dx, y: object.y + dy }
    })
  }
  return gesture.objects.map(object => ({ ...object, x: object.x + dx, y: object.y + dy }))
}

function draftSelection(active: Extract<Gesture, { kind: 'transform-selection' }>, end: Point, objects: Map<string, CanvasObject>, shift: boolean, alt: boolean) {
  if (active.rotate) {
    const pivot = center(active.bounds)
    let angle = Math.atan2(end.y - pivot.y, end.x - pivot.x) -
      Math.atan2(active.start.y - pivot.y, active.start.x - pivot.x)
    if (shift) angle = Math.round(angle / (Math.PI / 12)) * Math.PI / 12
    return rotateSelection(active.objects, active.bounds, angle, objects)
  }
  return resizeSelection(active.objects, active.bounds, active.direction,
    { x: end.x - active.start.x, y: end.y - active.start.y }, objects, shift, alt)
}

function draftPie(active: Extract<Gesture, { kind: 'pie-angle' }>, point: Point, objects: Map<string, CanvasObject>, shift: boolean) {
  const bounds = worldBounds(active.object, objects)
  const mid = center(bounds)
  const local = rotatePoint(point, mid, -(active.object.angle ?? 0))
  const x = (local.x - mid.x) / Math.max(bounds.w / 2, 1) * (active.object.flip_x ? -1 : 1)
  const y = (local.y - mid.y) / Math.max(bounds.h / 2, 1) * (active.object.flip_y ? -1 : 1)
  let angle = Math.atan2(y, x)
  if (shift) angle = Math.round(angle / (Math.PI / 12)) * Math.PI / 12
  const pie = active.object.pie ?? { start: 0, end: Math.PI * 1.5 }
  // Keep the edited angle close to its previous unwrapped value.
  const previous = pie[active.end]
  while (angle - previous > Math.PI) angle -= 2 * Math.PI
  while (previous - angle > Math.PI) angle += 2 * Math.PI
  if (angle > Math.PI * 2) angle -= Math.PI * 2
  if (angle < -Math.PI * 2) angle += Math.PI * 2
  return { ...active.object, pie: { ...pie, [active.end]: angle } }
}

function draftRotation(active: Extract<Gesture, { kind: 'rotate' }>, point: Point, shift: boolean) {
  const delta = Math.atan2(point.y - active.center.y, point.x - active.center.x) -
    Math.atan2(active.start.y - active.center.y, active.start.x - active.center.x)
  let angle = (active.object.angle ?? 0) + delta
  if (shift) angle = Math.round(angle / (Math.PI / 12)) * Math.PI / 12
  return { ...active.object, angle: angle % (Math.PI * 2) }
}

function snapPoint(point: Point, step: number): Point {
  return { x: Math.round(point.x / step) * step, y: Math.round(point.y / step) * step }
}

function containing(area: Bounds, box: Bounds) {
  return area.x <= box.x && area.y <= box.y && area.x + area.w >= box.x + box.w && area.y + area.h >= box.y + box.h
}

function pointInPolygon(point: Point, polygon: Point[]) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!, b = polygon[j]!
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

function lassoHits(points: Point[], bounds: Bounds, contain: boolean) {
  const corners = [{ x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.w, y: bounds.y },
    { x: bounds.x + bounds.w, y: bounds.y + bounds.h }, { x: bounds.x, y: bounds.y + bounds.h }]
  if (contain) return corners.every(point => pointInPolygon(point, points))
  if (corners.some(point => pointInPolygon(point, points)) || points.some(point => containing(bounds, { ...point, w: 0, h: 0 }))) return true
  function cross(a: Point, b: Point, c: Point) {
    return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
  }
  return points.some((a, index) => {
    const b = points[(index + 1) % points.length]!
    return corners.some((c, corner) => {
      const d = corners[(corner + 1) % corners.length]!
      return intersects(rectFrom(a, b), rectFrom(c, d)) && cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0
    })
  })
}

type Axis = 'x' | 'y'
// A moving object and one that stays, joined by an edge: their centers when
// the drag began.
export type Tie = { mine: string, other: string, from: Point, to: Point }
export type DockGuide = { axis: Axis, at: number, start: number, end: number, centers: Point[] }

// Screen pixels within which connected objects line up, and what it takes to
// pull them apart.
const dockDistance = 6
const undockDistance = 10

export function connectionTies(moving: CanvasObject[], objects: Map<string, CanvasObject>): Tie[] {
  const ids = new Set(moving.map(object => object.id))
  function moves(id: string) {
    const seen = new Set<string>()
    let next: string | undefined = id
    while (next && !seen.has(next)) {
      if (ids.has(next)) return true
      seen.add(next)
      const object = objects.get(next)
      next = object && containerId(object)
    }
    return false
  }
  return [...objects.values()].flatMap(edge => {
    const from = line(edge) && edge.from ? objects.get(edge.from) : undefined
    const to = edge.to ? objects.get(edge.to) : undefined
    if (!from || !to || moves(from.id) === moves(to.id)) return []
    const [mine, other] = moves(from.id) ? [from, to] : [to, from]
    return [{ mine: mine.id, other: other.id, from: center(worldBounds(mine, objects)), to: center(worldBounds(other, objects)) }]
  })
}

// Line up a dragged object with the ones its edges lead to. The tie in hand
// holds longer than it takes to catch, so it does not flicker at the limit.
export function dockMovement(ties: Tie[], docked: Partial<Record<Axis, Tie>>, delta: Point, zoom: number, held?: Axis) {
  const next: Partial<Record<Axis, Tie>> = {}
  const moved = { ...delta }
  for (const axis of ['x', 'y'] as const) {
    if (axis === held) continue
    const off = (tie: Tie) => tie.to[axis] - tie.from[axis] - delta[axis]
    const current = docked[axis]
    let tie = current && Math.abs(off(current)) * zoom <= undockDistance ? current : undefined
    if (!tie) {
      for (const candidate of ties) {
        const gap = Math.abs(off(candidate))
        if (gap * zoom <= dockDistance && (!tie || gap < Math.abs(off(tie)))) tie = candidate
      }
    }
    if (!tie) continue
    next[axis] = tie
    moved[axis] += off(tie)
  }
  return { delta: moved, docked: next }
}

export function dockGuides(ties: Tie[], docked: Partial<Record<Axis, Tie>>, delta: Point, objects: Map<string, CanvasObject>, zoom: number): DockGuide[] {
  return (['x', 'y'] as const).flatMap(axis => {
    const tie = docked[axis]
    if (!tie) return []
    const at = tie.to[axis]
    const across = axis === 'x' ? 'y' : 'x'
    const size = axis === 'x' ? 'h' : 'w'
    // Every connected object on this line belongs to the guide.
    const aligned = new Map<string, { bounds: Bounds, center: Point }>()
    for (const { mine, other, from, to } of ties) {
      for (const [id, middle, shift] of [[mine, { x: from.x + delta.x, y: from.y + delta.y }, delta], [other, to, { x: 0, y: 0 }]] as const) {
        const object = objects.get(id)
        if (!object || Math.abs(middle[axis] - at) * zoom >= .5) continue
        const bounds = visibleBounds(object, objects)
        aligned.set(id, { bounds: { ...bounds, x: bounds.x + shift.x, y: bounds.y + shift.y }, center: middle })
      }
    }
    const items = [...aligned.values()]
    return [{ axis, at, centers: items.map(item => item.center),
      start: Math.min(...items.map(({ bounds }) => bounds[across])) - 18 / zoom,
      end: Math.max(...items.map(({ bounds }) => bounds[across] + bounds[size])) + 18 / zoom }]
  })
}

export function snapMovement(active: Extract<Gesture, { kind: 'move' | 'resize' }>, end: Point, objects: Map<string, CanvasObject>,
  settings: ViewPreferences, zoom: number) {
  const roots = active.kind === 'move' ? active.objects : [active.object]
  if (!roots.length) return { point: end, guides: {} }
  const bounds = roots.map(object => worldBounds(object, objects))
  const x = Math.min(...bounds.map(box => box.x))
  const y = Math.min(...bounds.map(box => box.y))
  const right = Math.max(...bounds.map(box => box.x + box.w))
  const bottom = Math.max(...bounds.map(box => box.y + box.h))
  const point = { ...end }
  const guides: Partial<Point> = {}
  const others: Bounds[] = []
  if (settings.align || settings.midpoints || (settings.equalGaps && active.kind === 'move')) {
    const moving = new Set(roots.map(object => object.id))
    for (const object of objects.values()) {
      if (moving.has(object.id) || moving.has(object.frame ?? '') || moving.has(object.anchor ?? '') || object.kind === 'thread' || line(object)) continue
      const box = clippedBounds(object, objects)
      if (box) others.push(box)
    }
  }
  for (const axis of ['x', 'y'] as const) {
    const lower = axis === 'x' ? x : y
    const upper = axis === 'x' ? right : bottom
    const size = axis === 'x' ? 'w' : 'h'
    const delta = point[axis] - active.start[axis]
    const edge = active.kind === 'resize' ? upper : lower
    if (settings.snap) point[axis] += Math.round((edge + delta) / settings.snapSize) * settings.snapSize - edge - delta
    const shifted = point[axis] - active.start[axis]
    let bestDelta = Infinity
    let bestGuide = 0
    function consider(delta: number, guide: number) {
      // Keep the first guide on ties, including ties with equal gaps.
      if (Math.abs(delta) < Math.abs(bestDelta)) {
        bestDelta = delta
        bestGuide = guide
      }
    }
    const start = active.kind === 'resize' ? lower : lower + shifted
    const end = upper + shifted
    const mid = (start + end) / 2
    for (const box of others) {
      if (settings.align) {
        for (const own of active.kind === 'resize' ? [end] : [start, end]) {
          for (const target of [box[axis], box[axis] + box[size]]) consider(target - own, target)
        }
      }
      if (settings.midpoints) {
        const target = box[axis] + box[size] / 2
        consider((target - mid) * (active.kind === 'resize' ? 2 : 1), target)
      }
    }
    if (settings.equalGaps && active.kind === 'move') {
      const left = others.filter(box => box[axis] + box[size] <= mid).sort((a, b) => b[axis] + b[size] - a[axis] - a[size])[0]
      const right = others.filter(box => box[axis] >= mid).sort((a, b) => a[axis] - b[axis])[0]
      if (left && right && right[axis] - left[axis] - left[size] >= end - start) {
        const target = (right[axis] + left[axis] + left[size]) / 2
        consider(target - mid, target)
      }
    }
    if (Math.abs(bestDelta) <= 8 / zoom) {
      point[axis] += bestDelta
      guides[axis] = bestGuide
    }
  }
  return { point, guides }
}

function pinPosition(gesture: Extract<Gesture, { kind: 'move-pin' }>, end: Point, objects: Map<string, CanvasObject>): Point {
  const { object, start } = gesture
  const parent = object.anchor ? objects.get(object.anchor) : undefined
  const x = object.x + (end.x - start.x)
  const y = object.y + (end.y - start.y)
  // Pin coordinates locate the center of the button, including at a parent's edge.
  return parent ? { x: Math.max(0, Math.min(parent.w, x)), y: Math.max(0, Math.min(parent.h, y)) } : { x, y }
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function pinchData(touches: Map<number, Point>) {
  const [a, b] = touches.entries()
  if (!a || !b) return
  return { fingers: [a[0], b[0]], center: { x: (a[1].x + b[1].x) / 2, y: (a[1].y + b[1].y) / 2 },
    distance: Math.max(1, distance(a[1], b[1])) }
}

type TouchGesture =
  | { kind: 'blocked' | 'awaiting-pair' }
  | ({ kind: 'pinch', camera: Camera, latest: Camera } & NonNullable<ReturnType<typeof pinchData>>)

function dragThreshold(pointerType: string) {
  return pointerType === 'touch' ? 8 : 3
}

export function useCanvasGestures(options: GestureOptions) {
  const { camera, setCamera, objects, selection, setSelection, tool, canEdit, canComment,
    space, snapSettings, bucketColor, panWithFinger, addText, addThread, moveThread, commit, erase, cursor, interrupt, revision, conflict, notice, activate } = options
  const gesture = useRef<Gesture>(undefined)
  const lastClick = useRef<{ id?: string, at: number, point: Point, pointerType: string }>(undefined)
  const lastEndpoint = useRef<{ id: string, end: 'start' | 'end', at: number }>(undefined)
  const pendingLine = useRef<{ ink: Extract<Gesture, { kind: 'ink' }>, at: number, screen: Point }>(undefined)
  const touches = useRef(new Map<number, Point>())
  const touchGesture = useRef<TouchGesture>(undefined)
  const [connectFrom, setConnectFrom] = useState<string>()
  const [markDraft, setMarkDraft] = useState<CanvasObject>()
  const [objectDraft, setObjectDraft] = useState<CanvasObject[]>([])
  const [marquee, setMarquee] = useState<Bounds>()
  const [lasso, setLasso] = useState<Point[]>([])
  const [snapGuides, setSnapGuides] = useState<Partial<Point>>({})
  const [eraseDraft, setEraseDraft] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [dockLines, setDockLines] = useState<DockGuide[]>([])
  const [bindHints, setBindHints] = useState<string[]>([])
  const [vertexSelection, setVertexSelection] = useState<{ id: string, indices: number[] }>()

  function clearGesture() {
    gesture.current = undefined
    setMarkDraft(undefined)
    setObjectDraft([])
    setMarquee(undefined)
    setLasso([])
    setSnapGuides({})
    setEraseDraft([])
    setDragging(false)
    setDockLines([])
    setBindHints([])
  }

  function reset() {
    pendingLine.current = undefined
    setVertexSelection(undefined)
    clearGesture()
    lastClick.current = undefined
    setConnectFrom(undefined)
    if (touches.current.size) touchGesture.current = { kind: 'blocked' }
  }

  function hintBinding(...ids: (string | undefined)[]) {
    const next = ids.filter(id => id !== undefined)
    setBindHints(current => current.length === next.length && current.every((id, i) => id === next[i]) ? current : next)
  }

  // Resolve a drag through the grid, the optional guides and the objects it is
  // connected to. The preview and the saved position share the result.
  function placeMovement(active: Extract<Gesture, { kind: 'move' | 'resize' }>, world: Point, event: ReactPointerEvent<HTMLElement>) {
    if (event.ctrlKey || event.metaKey) {
      if (active.kind === 'move') active.docked = undefined
      return { point: world, guides: {}, docks: [] }
    }
    const snap = snapSettings.snap || snapSettings.align || snapSettings.midpoints || snapSettings.equalGaps
      ? snapMovement(active, world, objects, snapSettings, camera.zoom) : { point: world, guides: {} as Partial<Point> }
    if (active.kind !== 'move' || active.duplicate || !snapSettings.docking) return { ...snap, docks: [] }
    active.ties ??= connectionTies(active.objects, objects)
    const ties = active.ties
    const raw = { x: world.x - active.start.x, y: world.y - active.start.y }
    const held = event.shiftKey ? Math.abs(raw.x) >= Math.abs(raw.y) ? 'y' : 'x' : undefined
    const dock = dockMovement(ties, active.docked ?? {}, raw, camera.zoom, held)
    active.docked = dock.docked
    const delta = { x: snap.point.x - active.start.x, y: snap.point.y - active.start.y }
    const guides = { ...snap.guides }
    for (const axis of ['x', 'y'] as const) {
      if (axis === held) { delta[axis] = 0; delete guides[axis] }
      if (dock.docked[axis]) { delta[axis] = dock.delta[axis]; delete guides[axis] }
    }
    return { point: { x: active.start.x + delta.x, y: active.start.y + delta.y }, guides,
      docks: dockGuides(ties, dock.docked, delta, objects, camera.zoom) }
  }

  function targetObject(target: Element | null) {
    const id = target?.closest<HTMLElement>('[data-object]')?.dataset.object
    return id && objects.get(id) || undefined
  }

  function edgeTarget(point: Point, kind: 'arrow' | 'connection', ...exclude: (string | undefined)[]) {
    if (kind === 'arrow' && !snapSettings.binding) return
    return bindTarget(point, objects, 10 / camera.zoom, kind, new Set(exclude.filter(id => id !== undefined)))
  }

  function eraseThrough(active: Extract<Gesture, { kind: 'erase' }>, point: Point, restore = false) {
    const previous = active.point
    const steps = Math.min(150, Math.max(1, Math.ceil(distance(previous, point) / 5)))
    const size = active.ids.size
    for (let step = 1; step <= steps; step++) {
      const x = previous.x + (point.x - previous.x) * step / steps
      const y = previous.y + (point.y - previous.y) * step / steps
      if (restore) {
        for (const target of document.elementsFromPoint(x, y)) {
          if (target.closest('[data-ui]')) break
          const object = targetObject(target)
          if (object) active.ids.delete(object.id)
        }
      } else {
        const target = document.elementFromPoint(x, y)
        const object = target?.closest('[data-ui]') ? undefined : targetObject(target)
        if (object && !object.locked && !['artifact', 'canvas', 'frame', 'thread'].includes(object.kind)) active.ids.add(object.id)
      }
    }
    active.point = point
    if (size !== active.ids.size) setEraseDraft([...active.ids])
  }

  function attachmentFor(target: CanvasObject | undefined, point: Point): Attachment | undefined {
    const seen = new Set<string>()
    let object = target
    while (object && !seen.has(object.id)) {
      seen.add(object.id)
      if (object.kind === 'artifact' || object.kind === 'canvas') {
        const bounds = worldBounds(object, objects)
        if (intersects(bounds, { ...point, w: 0, h: 0 })) {
          return { id: object.id, point: bounds, revision: object.kind === 'artifact' ? revision(object.id) : undefined }
        }
        return
      }
      object = object.anchor ? objects.get(object.anchor) : undefined
    }
  }

  function start(event: ReactPointerEvent<HTMLElement>) {
    if (!(event.target instanceof Element) || (event.button !== 0 && event.button !== 1 && event.button !== 2)) return
    const touch = event.pointerType === 'touch'
    const pin = event.button === 0
      ? event.target.closest<HTMLButtonElement>(touch ? '.canvas-pin' : '.canvas-pin[data-movable]')
      : null
    if (!pin && event.target.closest('[data-ui]')) return
    const screenStart = localPoint(event)
    if (touch) {
      touches.current.set(event.pointerId, screenStart)
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      if (gesture.current && gesture.current.pointerType !== 'touch') touchGesture.current = { kind: 'blocked' }
      if (touchGesture.current?.kind === 'blocked' || touchGesture.current?.kind === 'pinch') return
      const pair = pinchData(touches.current)
      if (pair) {
        interrupt()
        pendingLine.current = undefined
        clearGesture()
        lastClick.current = undefined
        touchGesture.current = { ...pair, kind: 'pinch', camera, latest: camera }
        return
      }
    } else if (event.pointerType === 'pen' && touches.current.size &&
      (!gesture.current && touchGesture.current?.kind === 'blocked' || panWithFinger && gesture.current?.pointerType === 'touch')) {
      pendingLine.current = undefined
      clearGesture()
      lastClick.current = undefined
      touchGesture.current = { kind: 'blocked' }
    } else if (gesture.current || touches.current.size) return
    if (!pin && event.button !== 2) interrupt()
    const rawStart = worldPoint(screenStart, camera)
    const snapStart = snapSettings.snap && !event.ctrlKey && !event.metaKey && event.button === 0 && canEdit &&
      ['rect', 'ellipse', 'diamond', 'frame', 'note', 'text', 'line', 'arrow'].includes(tool)
    const start = snapStart ? snapPoint(rawStart, snapSettings.snapSize) : rawStart
    cursor(rawStart)
    const base = { pointer: event.pointerId, pointerType: event.pointerType, start, screenStart, moved: false }
    const object = targetObject(event.target)
    const attachment = attachmentFor(object, rawStart)
    const blankSelect = touch && tool === 'select' && !object && !space
    const pan = tool === 'hand' || space || event.button === 1 || event.button === 2
    const fingerPan = touch && panWithFinger
    const handle = event.button === 0 && canEdit && !pan && !fingerPan ? event.target.closest<HTMLElement>('[data-endpoint]') : null
    const handled = handle && objects.get(handle.dataset.object ?? '')
    const vertex = event.button === 0 && canEdit && !pan && !fingerPan ? event.target.closest<HTMLElement>('[data-vertex]') : null
    const vertObject = vertex && objects.get(vertex.dataset.object ?? '')
    if (!vertex || vertexSelection?.id !== vertObject?.id) setVertexSelection(undefined)
    const groupHandle = event.button === 0 && canEdit && !pan && !fingerPan && event.target.closest('[data-group-transform]')
    if (groupHandle && event.target.closest('[data-resize], [data-rotate]')) {
      const items = transformRoots(selection, objects)
      const bounds = transformBounds(items, objects)
      const rotate = !!event.target.closest('[data-rotate]')
      if (bounds && (!rotate || canRotate(items))) {
        gesture.current = { ...base, kind: 'transform-selection', objects: items, bounds,
          direction: event.target.closest<HTMLElement>('[data-resize]')?.dataset.resize || 'se', rotate }
      }
    } else if (handled && !handled.locked && line(handled)) {
      const end = handle.dataset.endpoint === 'start' ? 'start' : 'end'
      gesture.current = { ...base, kind: 'endpoint', object: handled, end }
    } else if (event.button === 0 && canEdit && !pan && !fingerPan && object && !object.locked &&
      event.target.closest('[data-elbow-segment]')) {
      const handle = event.target.closest<HTMLElement>('[data-elbow-segment]')
      const segment = elbowSegments(object, worldBounds(object, objects), objects)[Number(handle?.dataset.elbowSegment)]
      if (segment) gesture.current = { ...base, kind: 'elbow-segment', object, segment, handle: true }
    } else if (vertex?.hasAttribute('data-midpoint') && vertObject && !vertObject.locked && canBend(vertObject) && !event.altKey) {
      gesture.current = { ...base, kind: 'bend', object: vertObject }
    } else if (vertex && vertObject && !vertObject.locked && line(vertObject)) {
      const index = Number(vertex.dataset.vertex)
      const insert = vertex.hasAttribute('data-midpoint')
      const previous = vertexSelection?.id === vertObject.id ? vertexSelection.indices : []
      const indices = insert ? [index] : event.shiftKey ? previous.includes(index) ? previous.filter(i => i !== index) : [...previous, index] :
        previous.includes(index) ? previous : [index]
      setVertexSelection({ id: vertObject.id, indices })
      gesture.current = { ...base, kind: 'vertex', object: vertObject, index, insert, indices: indices.length ? indices : [index] }
    } else if (object && line(object) && !object.locked && canEdit && !pan && !fingerPan && event.target.closest('[data-label-position]')) {
      gesture.current = { ...base, kind: 'label-position', object }
    } else if (object && object.kind === 'ellipse' && !object.locked && canEdit && !pan && !fingerPan && event.target.closest('[data-pie-angle]')) {
      const handle = event.target.closest<HTMLElement>('[data-pie-angle]')
      gesture.current = { ...base, kind: 'pie-angle', object, end: handle?.dataset.pieAngle === 'start' ? 'start' : 'end' }
    } else if (object && !object.locked && canEdit && !pan && !fingerPan && event.target.closest('[data-rotate]')) {
      gesture.current = { ...base, kind: 'rotate', object, center: center(worldBounds(object, objects)) }
    } else if (pin && object?.kind === 'thread') {
      pin.focus({ preventScroll: true })
      gesture.current = fingerPan || !pin.hasAttribute('data-movable')
        ? { ...base, kind: 'pan', camera, tap: { kind: 'pin', id: object.id } }
        : { ...base, kind: 'move-pin', object }
    } else if (blankSelect && !fingerPan) {
      gesture.current = { ...base, kind: 'pan', camera, tap: { kind: 'blank' } }
    } else if (pan || fingerPan) {
      gesture.current = { ...base, kind: 'pan', camera }
    } else if (canEdit && tool === 'bucket') {
      gesture.current = { ...base, kind: 'bucket' }
    } else if (canEdit && tool === 'eraser') {
      const point = { x: event.clientX, y: event.clientY }
      const active = { ...base, kind: 'erase', point, ids: new Set<string>() } as const
      eraseThrough(active, point, event.altKey)
      gesture.current = active
    } else if ((tool === 'note' || tool === 'text') && canEdit) {
      gesture.current = { ...base, kind: 'add-text', tool, attachment }
    } else if (tool === 'thread' && canComment) {
      gesture.current = { ...base, kind: 'add-thread', object: object && !line(object) && object.kind !== 'thread' ? object : undefined }
    } else if (canEdit && isInkTool(tool)) {
      const anchor = bindsEnds(tool) ? edgeTarget(start, tool) : undefined
      const pending = pendingLine.current
      if (pending && pending.ink.tool === tool && lineTool(tool)) {
        gesture.current = { ...pending.ink, ...base, start: pending.ink.start }
      } else if (tool === 'connection' && (!anchor || connectFrom && connectFrom !== anchor.id)) {
        gesture.current = { ...base, kind: 'connection-click', from: connectFrom, to: anchor?.id }
      } else {
        gesture.current = { ...base, kind: 'ink', tool, id: requestId(), points: [start], attachment: tool === 'frame' ? undefined : attachment,
          from: anchor?.id, fromPort: anchor && (event.ctrlKey || event.metaKey) ? fixedPort(anchor, start, objects) : undefined, pressures: freehand(tool) && event.pointerType === 'pen' ? [event.pressure] : undefined }
      }
    } else if (tool === 'lasso') {
      if (!event.shiftKey) setSelection([])
      gesture.current = { ...base, kind: 'lasso', existing: event.shiftKey ? selection : [], points: [start] }
    } else if (object && !object.locked && event.target.closest('[data-resize]') && canEdit) {
      const handle = event.target.closest<HTMLElement>('[data-resize]')
      gesture.current = { ...base, kind: 'resize', object, direction: handle?.dataset.resize || 'se' }
    } else if (object && !object.locked && canEdit && tool === 'select' && !event.altKey &&
      selection.length === 1 && selection[0] === object.id && object.style?.route === 'elbow') {
      const segment = segmentAt(start, elbowSegments(object, worldBounds(object, objects), objects), 10 / camera.zoom)
      gesture.current = segment ? { ...base, kind: 'elbow-segment', object, segment } :
        { ...base, kind: 'move', objects: [object], target: object.id }
    } else if (object) {
      const deep = event.ctrlKey || event.metaKey
      const unit = selectionUnit(object.id, objects, deep)
      const selected = event.shiftKey
        ? unit.every(id => selection.includes(id)) ? selection.filter(id => !unit.includes(id)) : [...new Set([...selection, ...unit])]
        : !deep && unit.every(id => selection.includes(id)) ? selection : unit
      if (!touch) setSelection(selected)
      const nextSelection = touch ? selected : undefined
      const cycleFrom = event.altKey && selection.length === 1 ? selection[0] : undefined
      if (canEdit && selected.includes(object.id) && !object.locked) {
        const moving = movingObjects(selected, objects).filter(item => item.kind !== 'thread' && !item.locked)
        const duplicate = event.altKey && moving.length ? duplicateSelection(moving.map(item => item.id), objects, 0) : undefined
        gesture.current = { ...base, kind: 'move', objects: moving, target: object.id, selected: nextSelection, duplicate, cycleFrom }
      } else gesture.current = { ...base, kind: 'pick', target: object.id, selected: nextSelection, cycleFrom }
    } else {
      if (!event.shiftKey) setSelection([])
      gesture.current = { ...base, kind: 'marquee', existing: event.shiftKey ? selection : [] }
    }
    if (gesture.current && !touch) {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
    }
  }

  function move(event: ReactPointerEvent<HTMLElement>) {
    const point = localPoint(event)
    if (event.pointerType === 'touch') {
      if (!touches.current.has(event.pointerId)) return
      touches.current.set(event.pointerId, point)
      const active = touchGesture.current
      if (active) {
        if (active.kind === 'pinch' && active.fingers.includes(event.pointerId)) {
          const pair = pinchData(touches.current)
          if (pair) {
            const anchor = worldPoint(active.center, active.camera)
            const zoom = clampZoom(active.camera.zoom * pair.distance / active.distance)
            active.latest = { x: anchor.x - pair.center.x / zoom, y: anchor.y - pair.center.y / zoom, zoom }
            setCamera(active.latest)
          }
        }
        return
      }
    }
    const active = gesture.current
    if (active && active.pointer !== event.pointerId) return
    const world = worldPoint(point, camera)
    cursor(world)
    if (!active && pendingLine.current && canEdit && pendingLine.current.ink.tool === tool) {
      const ink = pendingLine.current.ink
      const to = ink.tool === 'arrow' ? edgeTarget(world, 'arrow', ink.from)?.id : undefined
      setMarkDraft(mark(ink, constrain(ink, world, event.shiftKey), to))
      hintBinding(ink.from, to)
      return
    }
    if (!active && canEdit && bindsEnds(tool) && event.pointerType !== 'touch') {
      hintBinding(edgeTarget(world, tool)?.id)
      return
    }
    if (!active) return
    const wasMoved = active.moved
    active.moved ||= distance(point, active.screenStart) > dragThreshold(active.pointerType)
    if (!active.moved && active.kind !== 'ink' && active.kind !== 'erase') return
    if (active.kind === 'add-text') { if (active.moved) setMarquee(rectFrom(active.start, world)); return }
    if (active.kind === 'add-thread' || active.kind === 'pick' || active.kind === 'connection-click' || active.kind === 'bucket') return
    setDragging(true)
    switch (active.kind) {
      case 'pan':
        if ((active.tap?.kind === 'pin' || event.buttons === 2) && !wasMoved) interrupt()
        setCamera({ x: active.camera.x - (point.x - active.screenStart.x) / active.camera.zoom,
          y: active.camera.y - (point.y - active.screenStart.y) / active.camera.zoom, zoom: active.camera.zoom })
        break
      case 'transform-selection': {
        const draft = draftSelection(active, world, objects, event.shiftKey, event.altKey)
        setObjectDraft(active.rotate ? draft : frameResizeDraft(draft, objects))
        break
      }
      case 'move':
      case 'resize': {
        const snap = placeMovement(active, world, event)
        const draft = draftMove(active, snap.point, event.shiftKey, event.altKey)
        setObjectDraft(active.kind === 'resize' ? frameResizeDraft(draft, objects) : draft)
        setSnapGuides(snap.guides)
        setDockLines(snap.docks)
        break
      }
      case 'move-pin':
        if (!canEdit) return clearGesture()
        if (!wasMoved) interrupt()
        setObjectDraft([{ ...active.object, ...pinPosition(active, world, objects) }])
        break
      case 'pie-angle':
        setObjectDraft([draftPie(active, world, objects, event.shiftKey)])
        break
      case 'rotate':
        setObjectDraft([draftRotation(active, world, event.shiftKey)])
        break
      case 'elbow-segment':
        setObjectDraft([moveElbowSegment(active.object, active.segment,
          { x: world.x - active.start.x, y: world.y - active.start.y }, objects)])
        break
      case 'bend':
        setObjectDraft([bendLine(active.object, { x: world.x - active.start.x, y: world.y - active.start.y }, objects, camera.zoom)])
        break
      case 'label-position':
        setObjectDraft([moveLabel(active.object, world, objects)])
        break
      case 'vertex':
        setObjectDraft([moveVertex(active, world, objects)])
        break
      case 'endpoint': {
        const { object, end } = active
        const other = end === 'start' ? object.to : object.from
        const target = bindsEnds(object.kind) ? edgeTarget(world, object.kind, object.id, other)?.id : undefined
        hintBinding(other, target)
        setObjectDraft([moveEnd(object, end, world, target, objects, event.ctrlKey || event.metaKey)])
        break
      }
      case 'marquee':
        setMarquee(rectFrom(active.start, world))
        break
      case 'lasso':
        if (distance(active.points.at(-1) ?? world, world) > 3 / camera.zoom) {
          active.points.push(world)
          setLasso([...active.points])
        }
        break
      case 'erase':
        eraseThrough(active, { x: event.clientX, y: event.clientY }, event.altKey)
        break
      case 'ink': {
        if (freehand(active.tool) && active.points.length < 2048) {
          const points = event.nativeEvent.getCoalescedEvents?.() ?? []
          const bounds = event.currentTarget.getBoundingClientRect()
          for (const sample of points.length ? points : [event.nativeEvent]) {
            const next = worldPoint({ x: sample.clientX - bounds.left, y: sample.clientY - bounds.top }, camera)
            if (active.points.length < 2048 && distance(active.points.at(-1) ?? next, next) > 0.5 / camera.zoom) {
              active.points.push(next)
              active.pressures?.push(sample.pressure)
            }
          }
        }
        if (bindsEnds(active.tool)) {
          const target = edgeTarget(world, active.tool, active.from)
          active.to = target?.id
          active.toPort = target && (event.ctrlKey || event.metaKey) ? fixedPort(target, world, objects) : undefined
          hintBinding(active.from, active.to)
        }
        const end = snapSettings.snap && !freehand(active.tool) && active.tool !== 'connection' && !event.ctrlKey && !event.metaKey
          ? snapPoint(world, snapSettings.snapSize) : world
        const draft = mark(active, constrain(active, end, event.shiftKey), active.to, false, event.altKey)
        setMarkDraft(active.tool === 'auto-shape' ? recognizeShape(draft, camera.zoom) : draft)
      }
    }
  }

  function endTouch(pointer: number) {
    if (!touches.current.delete(pointer)) return
    const active = touchGesture.current
    if (!touches.current.size) {
      touchGesture.current = undefined
    } else if (active?.kind === 'pinch' && active.fingers.includes(pointer)) {
      const pair = pinchData(touches.current)
      // Rebase when a third finger takes the place of an original finger.
      touchGesture.current = pair
        ? { ...pair, kind: 'pinch', camera: active.latest, latest: active.latest }
        : { kind: 'awaiting-pair' }
    }
  }

  function commitInk(ink: Extract<Gesture, { kind: 'ink' }>, end: Point, to?: string, alt = false) {
    if (ink.from && !objects.has(ink.from) || ink.attachment && !objects.has(ink.attachment.id)) {
      conflict()
      return
    }
    const draft = mark(ink, end, to, true, alt)
    const object = ink.tool === 'auto-shape' ? recognizeShape(draft, camera.zoom) : draft
    if (object.kind === 'frame') commit([object, ...frameContents(object, objects)])
    else commit([placeInFrame(object, objects)])
    setSelection([object.id])
    setConnectFrom(undefined)
  }

  function finalizeLine(closed = false) {
    const pending = pendingLine.current
    if (!pending) return false
    pendingLine.current = undefined
    if (pending.ink.points.length > 1) {
      const end = pending.ink.points.at(-1)!
      const to = pending.ink.tool === 'arrow' ? edgeTarget(end, 'arrow', pending.ink.from)?.id : undefined
      if (closed && pending.ink.tool === 'line') {
        const object = mark(pending.ink, end, undefined, true)
        commit([placeInFrame({ ...object, closed: true }, objects)])
        setSelection([object.id])
      } else commitInk(pending.ink, end, to)
    }
    clearGesture()
    return true
  }

  function duplicateVertices() {
    if (!vertexSelection || selection.length !== 1 || selection[0] !== vertexSelection.id || !vertexSelection.indices.length) return false
    const object = objects.get(vertexSelection.id)
    if (!object || object.locked || !line(object)) return false
    const points = lineVertices(object, worldBounds(object, objects), objects)
    const marked = new Set(vertexSelection.indices)
    if (points.length + marked.size > 2048) return true
    const next: Point[] = []
    const indices: number[] = []
    const fixed: number[] = []
    for (const [index, point] of points.entries()) {
      const span = next.length
      next.push(point)
      if (object.fixed_segments?.includes(index)) fixed.push(span)
      if (!marked.has(index)) continue
      const following = points[index + 1] ?? (object.closed ? points[0] : undefined)
      if (following) {
        indices.push(next.length)
        next.push({ x: (point.x + following.x) / 2, y: (point.y + following.y) / 2 })
        if (object.fixed_segments?.includes(index)) fixed.push(span + 1)
      }
    }
    if (indices.length) {
      commit([withVertices({ ...object, fixed_segments: fixed.length ? fixed : undefined }, next, objects)])
      setVertexSelection({ id: object.id, indices })
    }
    return true
  }

  function deleteVertices() {
    if (!vertexSelection || selection.length !== 1 || !selection.includes(vertexSelection.id) || !vertexSelection.indices.length) return false
    const object = objects.get(vertexSelection.id)
    if (!object || object.locked || !line(object)) return false
    const vertices = lineVertices(object, worldBounds(object, objects), objects)
    const remaining = vertices.filter((_, i) => !vertexSelection.indices.includes(i))
    const minimum = object.closed ? 3 : 2
    if (remaining.length >= minimum) commit([withoutVertices(object, vertices, vertexSelection.indices, objects)])
    setVertexSelection(undefined)
    return true
  }

  function finish(event: ReactPointerEvent<HTMLElement>) {
    endTouch(event.pointerId)
    const active = gesture.current
    if (!active || active.pointer !== event.pointerId) return
    const point = localPoint(event)
    const rawEnd = worldPoint(point, camera)
    let snapped = rawEnd
    if (active.kind === 'move' || active.kind === 'resize') {
      snapped = placeMovement(active, rawEnd, event).point
    } else if (!event.ctrlKey && !event.metaKey && active.kind === 'ink' && !freehand(active.tool) && active.tool !== 'connection' && snapSettings.snap) {
      snapped = snapPoint(rawEnd, snapSettings.snapSize)
    }
    const end = constrain(active, snapped, event.shiftKey)
    const touch = active.pointerType === 'touch'
    if (touch || active.kind === 'move-pin' || active.kind === 'ink') active.moved ||= distance(point, active.screenStart) > dragThreshold(active.pointerType)
    const blankTap = active.kind === 'pan' && active.tap?.kind === 'blank' && !active.moved
    const objectClick = active.kind === 'move' || active.kind === 'pick' || active.kind === 'elbow-segment' && !active.handle
    if (objectClick && 'selected' in active && active.selected) setSelection(active.selected)
    if (objectClick && !active.moved && event.altKey) {
      const hits = [...new Set(document.elementsFromPoint(event.clientX, event.clientY)
        .map(targetObject).filter((item): item is CanvasObject => !!item).map(item => item.id))]
      if (hits.length) {
        const next = hits[(hits.indexOf(('cycleFrom' in active ? active.cycleFrom : undefined) ?? '') + 1) % hits.length]!
        setSelection(selectionUnit(next, objects, event.ctrlKey || event.metaKey))
        clearGesture()
        return
      }
    }
    if (blankTap && !event.shiftKey) setSelection([])
    if (!active.moved && !event.altKey && (objectClick || active.kind === 'marquee' || blankTap) && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      const previous = lastClick.current
      const at = performance.now()
      const id = objectClick ? active.kind === 'elbow-segment' ? active.object.id : active.target : undefined
      const object = id ? objects.get(id) : undefined
      if (previous && previous.pointerType === active.pointerType && previous.id === id &&
          at - previous.at < 475 && distance(point, previous.point) < (touch ? 12 : 7)) {
        lastClick.current = undefined
        if (object) {
          const range = document.caretRangeFromPoint?.(event.clientX, event.clientY)
          const text = range?.startContainer.parentElement?.closest('.canvas-text-content, .canvas-shape-label')
          activate(object, text && range ? range.startOffset : undefined)
        } else if (canEdit && tool === 'select') addText('text', active.start)
      } else lastClick.current = { id, at, point, pointerType: active.pointerType }
    } else lastClick.current = undefined
    if (active.kind === 'transform-selection') {
      if (active.moved) {
        if (active.objects.every(object => sameObject(object, objects.get(object.id)))) {
          const changes = draftSelection(active, end, objects, event.shiftKey, event.altKey)
          commit(active.rotate ? changes : resizeMembership(changes, objects))
        } else conflict()
      }
    } else if (active.kind === 'move' || active.kind === 'resize') {
      if (active.moved) {
        const original = active.kind === 'move' ? active.objects : [active.object]
        const changes = draftMove(active, end, event.shiftKey, event.altKey)
        if (active.kind === 'move' && active.duplicate) {
          if (original.every(item => objects.has(item.id))) {
            const all = new Map(objects)
            for (const item of changes) all.set(item.id, item)
            commit(reparentMoved(changes, all))
            setSelection(active.duplicate.selection)
            if (active.duplicate.selection.length === 1) { const copy = changes.find(item => item.id === active.duplicate!.selection[0]); if (copy && (copy.kind === 'text' || copy.kind === 'note')) activate(copy) }
          } else conflict()
          clearGesture()
          return
        }
        const translated = original.flatMap((before, index) => {
          const current = objects.get(before.id)
          const next = changes[index]
          if (!current || current.locked || !next || containerId(current) !== containerId(before) || current.group !== before.group) return []
          if (active.kind === 'move' && current.x === before.x && current.y === before.y) {
            return [{ ...current, x: next.x, y: next.y }]
          }
          if (active.kind === 'resize' && sameObject(current, before)) {
            return [next]
          }
          return []
        })
        if (translated.length === changes.length) commit(active.kind === 'move' ? reparentMoved(translated, objects) : resizeMembership(translated, objects))
        else conflict()
      }
    } else if (active.kind === 'bucket') {
      if (!active.moved) {
        const fill = bucketFill(end, objects, camera.zoom, bucketColor)
        if (fill) { commit([fill]); setSelection([fill.id]) }
        else notice('Choose an unlocked, enclosed region with a simpler outline.')
      }
    } else if (active.kind === 'elbow-segment') {
      const current = objects.get(active.object.id)
      if (active.moved && current && !current.locked) {
        if (!sameObject(current, active.object)) conflict()
        else commit([moveElbowSegment(active.object, active.segment, { x: end.x - active.start.x, y: end.y - active.start.y }, objects)])
      }
    } else if (active.kind === 'bend') {
      const current = objects.get(active.object.id)
      if (active.moved && current && !current.locked) {
        if (!sameObject(current, active.object)) conflict()
        else commit([bendLine(active.object, { x: end.x - active.start.x, y: end.y - active.start.y }, objects, camera.zoom)])
      }
    } else if (active.kind === 'label-position') {
      const current = objects.get(active.object.id)
      if (current && !current.locked) {
        if (active.moved) {
          if (!sameObject(current, active.object)) conflict()
          else commit([moveLabel(active.object, end, objects)])
        } else activate(current)
      }
    } else if (active.kind === 'pie-angle' || active.kind === 'rotate' || active.kind === 'vertex') {
      const current = objects.get(active.object.id)
      if (active.kind === 'vertex' && !active.insert && !active.moved && event.altKey && current && !current.locked &&
        sameObject(current, active.object) && (current.points?.length ?? 0) > (current.closed ? 3 : 2)) {
        const points = lineVertices(current, worldBounds(current, objects), objects)
        const remaining = points.filter((_, i) => !active.indices.includes(i))
        if (remaining.length >= (current.closed ? 3 : 2)) commit([withoutVertices(current, points, active.indices, objects)])
        setVertexSelection(undefined)
      } else if (active.moved && current && !current.locked) {
        if (!sameObject(current, active.object)) conflict()
        else commit([active.kind === 'rotate' ? draftRotation(active, end, event.shiftKey) :
          active.kind === 'pie-angle' ? draftPie(active, end, objects, event.shiftKey) :
          moveVertex(active, end, objects)])
      }
    } else if (active.kind === 'endpoint') {
      const current = objects.get(active.object.id)
      const previous = lastEndpoint.current
      const now = performance.now()
      const doubleClick = !active.moved && previous?.id === active.object.id && previous.end === active.end && now - previous.at < 475
      lastEndpoint.current = active.moved || doubleClick || event.altKey ? undefined : { id: active.object.id, end: active.end, at: now }
      if (!active.moved && (event.altKey || doubleClick) && current && !current.locked) {
        const field = active.end === 'start' ? 'start_head' : 'end_head'
        const head = current.style?.[field] ?? (active.end === 'end' && current.kind !== 'line' ? 'arrow' : 'none')
        commit([{ ...current, style: { ...current.style, [field]: head === 'none' ? 'arrow' : 'none' } }])
      } else if (active.moved && current && !current.locked) {
        if (!sameObject(current, active.object)) { conflict(); clearGesture(); return }
        const other = active.end === 'start' ? current.to : current.from
        const target = bindsEnds(current.kind) ? edgeTarget(end, current.kind, current.id, other)?.id : undefined
        const next = moveEnd(current, active.end, end, target, objects, event.ctrlKey || event.metaKey)
        if (next.kind === 'connection' && (!next.from || !next.to)) conflict()
        else commit([next])
      }
    } else if (active.kind === 'move-pin') {
      const current = objects.get(active.object.id)
      if (!active.moved && current) activate(current)
      else if (active.moved && canEdit) moveThread(active.object, pinPosition(active, end, objects))
    } else if (active.kind === 'pan' && active.tap?.kind === 'pin' && !active.moved) {
      const current = objects.get(active.tap.id)
      if (current) activate(current)
    } else if (active.kind === 'add-text') {
      if (!active.moved) addText(active.tool, active.start, active.attachment)
      else { const bounds = rectFrom(active.start, end); addText(active.tool, bounds, active.attachment, { w: Math.max(40, bounds.w), h: Math.max(40, bounds.h) }) }
    } else if (active.kind === 'add-thread') {
      if (!active.moved) addThread(active.start, active.object)
    } else if ((active.kind === 'marquee' || active.kind === 'lasso') && active.moved) {
      const area = rectFrom(active.start, end)
      const found = Array.from(objects.values()).filter(object => {
        const bounds = clippedBounds(object, objects)
        if (!bounds || 'locked' in object && object.locked) return false
        const contain = object.kind === 'frame' || snapSettings.selection === 'contain'
        return active.kind === 'lasso' ? lassoHits([...active.points, end], bounds, contain) :
          contain ? containing(area, bounds) : intersects(area, bounds)
      }).flatMap(object => selectionUnit(object.id, objects, event.ctrlKey || event.metaKey))
      setSelection([...new Set([...active.existing, ...found])])
    } else if (active.kind === 'erase') {
      eraseThrough(active, { x: event.clientX, y: event.clientY }, event.altKey)
      if (active.ids.size) erase([...active.ids])
    } else if (active.kind === 'connection-click' && !active.moved) {
      const previous = active.from ? objects.get(active.from) : undefined
      if (previous && active.to && objects.has(active.to)) {
        const from = worldBounds(previous, objects)
        const connection = mark({ ...active, kind: 'ink', id: requestId(), points: [], tool: 'connection', start: from,
          from: previous.id, attachment: attachmentFor(previous, from) }, active.start, active.to, true)
        commit([connection])
        setSelection([connection.id])
      }
      setConnectFrom(undefined)
    } else if (active.kind === 'ink') {
      const to = bindsEnds(active.tool) && (active.tool !== 'connection' || active.moved)
        ? edgeTarget(end, active.tool, active.from)?.id : undefined
      const bound = to ? objects.get(to) : undefined
      active.toPort = bound && (event.ctrlKey || event.metaKey) ? fixedPort(bound, end, objects) : undefined
      const shape = active.tool === 'rect' || active.tool === 'ellipse' || active.tool === 'diamond'
      if (lineTool(active.tool) && (!active.moved || pendingLine.current)) {
        const pending = pendingLine.current
        const at = performance.now()
        const isDouble = pending && at - pending.at < 475 && distance(point, pending.screen) < (touch ? 12 : 7)
        const previous = active.points.at(-1)!
        const close = active.tool === 'line' && active.points.length >= 3 && distance(active.points[0]!, end) * camera.zoom <= 10
        if (close) {
          pendingLine.current = { ink: active, at, screen: point }
          finalizeLine(true)
          return
        }
        if (active.points.length < 2048 && distance(previous, end) > .001) active.points = [...active.points, end]
        pendingLine.current = { ink: active, at, screen: point }
        if (isDouble || active.points.length >= 2048) finalizeLine()
        else {
          clearGesture()
          setMarkDraft(mark(active, end, to))
        }
        return
      }
      if (active.tool === 'connection' && active.from && !to) {
        setConnectFrom(active.from)
      } else if (active.moved || freehand(active.tool) || shape || active.tool === 'connection' && to) {
        const placed = active.moved || !shape ? active : { ...active,
          start: { x: active.start.x - defaultShape.w / 2, y: active.start.y - defaultShape.h / 2 } }
        const stop = active.moved || !shape ? end : { x: active.start.x + defaultShape.w / 2, y: active.start.y + defaultShape.h / 2 }
        commitInk(placed, stop, to, active.moved && event.altKey)
      }
    }
    clearGesture()
  }

  function cancel(event: ReactPointerEvent<HTMLElement>) {
    endTouch(event.pointerId)
    if (gesture.current?.pointer === event.pointerId) {
      lastClick.current = undefined
      pendingLine.current = undefined
      clearGesture()
    }
  }

  return { start, move, finish, cancel, reset, finalizeLine, linePending: !!pendingLine.current, lasso, snapGuides, dockLines, vertexSelection, duplicateVertices, deleteVertices, labelDragging: gesture.current?.kind === 'label-position', markDraft, objectDraft, marquee, dragging, connectFrom, eraseDraft, bindHints }
}

import { useRef, type PointerEvent } from 'react'
import { boundsOfPoints, rectFrom, worldPoint, zoomAt } from '../canvas/geometry'
import type { Camera, CanvasObject, Point } from '../canvas/model'
import { requestId } from '../request-id'

export type Drawing = 'rect' | 'ellipse' | 'diamond' | 'draw'
type Drag = {
  start: Point, camera: Camera, moved: boolean, id: number,
  action: { kind: 'pan' } | { kind: 'move' | 'resize', object: CanvasObject } |
    { kind: 'create', tool: Drawing, id: string, points: Point[] }
}
type Pair = { center: Point, distance: number }
type StageEvent = PointerEvent<HTMLDivElement>

function pair(touches: Map<number, Point>): Pair | undefined {
  const [a, b] = touches.values()
  if (a && b) return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
  }
}

function local(e: StageEvent) {
  const rect = e.currentTarget.getBoundingClientRect()
  return { x: e.clientX - rect.left, y: e.clientY - rect.top }
}

export function resizeObject(object: CanvasObject, dx: number, dy: number) {
  const min = object.kind === 'note' || object.kind === 'text' ? 40 : 12
  const resize = (size: number, delta: number) => Math.max(Math.min(size, min), size + delta)
  return { ...object, w: resize(object.w, dx), h: resize(object.h, dy) }
}

function transform({ start, camera, action, moved }: Drag, end: Point): CanvasObject | undefined {
  const dx = (end.x - start.x) / camera.zoom, dy = (end.y - start.y) / camera.zoom
  if (action.kind === 'pan') return
  if (action.kind !== 'create') {
    const o = action.object
    return action.kind === 'move' ? { ...o, x: o.x + dx, y: o.y + dy } : resizeObject(o, dx, dy)
  }
  const { tool, points, id } = action
  const to = worldPoint(end, camera)
  if (tool === 'draw') {
    if (!moved) return
    const last = points.at(-1)!
    if (Math.hypot(last.x - to.x, last.y - to.y) * camera.zoom >= 1) points.push(to)
    // Retain both endpoints while staying inside the canvas point limit.
    if (points.length > 2048) points.splice(0, points.length, ...points.filter((_, i) => i % 2 === 0))
    const bounds = boundsOfPoints(points)
    return { id, kind: tool, ...bounds, points: points.map(p => [p.x - bounds.x, p.y - bounds.y]), stroke: 3 }
  }
  const box = moved ? rectFrom(points[0]!, to) : { x: to.x - 80, y: to.y - 48, w: 160, h: 96 }
  return { id, kind: tool, ...box, w: Math.max(12, box.w), h: Math.max(12, box.h), filled: true, color: '#ae421e' }
}

export function useCanvasGestures({ camera, pan, drawing, target, preview, commit, place }: {
  camera: Camera, pan: (camera: Camera) => void, drawing?: Drawing,
  target: (id: string) => CanvasObject | undefined, preview: (object?: CanvasObject) => void,
  commit: (object: CanvasObject, action: Exclude<Drag['action']['kind'], 'pan'>) => void, place?: (at: Point) => void
}) {
  const touches = useRef(new Map<number, Point>())
  const drag = useRef<Drag>(undefined)
  const pinch = useRef<(Pair & { camera: Camera }) | undefined>(undefined)
  const suppress = useRef(false)

  function cancel() {
    drag.current = undefined
    pinch.current = undefined
    touches.current.clear()
    preview()
    suppress.current = true
  }

  function onPointerDown(e: StageEvent) {
    if (e.button !== 0 || !(e.target instanceof Element)) return
    const button = e.target.closest('button')
    const start = local(e)
    const id = e.pointerId
    const capture = button ?? e.currentTarget
    capture.setPointerCapture(id)
    touches.current.set(id, start)
    const both = pair(touches.current)
    // A second contact changes the whole gesture to navigation.
    // Never commit the one-finger preview when the pinch ends.
    if (both) {
      preview()
      suppress.current = true
      drag.current = undefined
      pinch.current = { ...both, camera }
      return
    }
    suppress.current = false
    const object = target(button?.dataset.id ?? '')
    const action: Drag['action'] = drawing ?
      { kind: 'create', tool: drawing, id: requestId(), points: [worldPoint(start, camera)] } :
      object ? { kind: button?.hasAttribute('data-resize') ? 'resize' : 'move', object } : { kind: 'pan' }
    drag.current = { id, start, camera, action, moved: false }
  }

  function onPointerMove(e: StageEvent) {
    if (!touches.current.has(e.pointerId)) return
    const end = local(e)
    touches.current.set(e.pointerId, end)
    const both = pair(touches.current)
    const initial = pinch.current
    if (both && initial) {
      const next = zoomAt(initial.camera, both.distance / initial.distance, initial.center)
      pan({ ...next, x: next.x + (initial.center.x - both.center.x) / next.zoom,
        y: next.y + (initial.center.y - both.center.y) / next.zoom })
      return
    }
    const active = drag.current
    if (!active || active.id !== e.pointerId) return
    const dx = end.x - active.start.x, dy = end.y - active.start.y
    if (!active.moved && Math.hypot(dx, dy) < 4) return
    suppress.current = active.moved = true
    const { x, y, zoom } = active.camera
    if (active.action.kind === 'pan') pan({ x: x - dx / zoom, y: y - dy / zoom, zoom })
    else preview(transform(active, end))
  }

  function onPointerUp(e: StageEvent) {
    touches.current.delete(e.pointerId)
    if (!touches.current.size) pinch.current = undefined
    const active = drag.current
    if (!active || active.id !== e.pointerId) return
    drag.current = undefined
    if (active.moved || active.action.kind === 'create') {
      suppress.current = true
      const object = transform(active, local(e))
      if (object && active.action.kind !== 'pan') commit(object, active.action.kind)
    } else if (place) {
      suppress.current = true
      place(worldPoint(local(e), camera))
    }
  }

  return { cancel, suppress, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: cancel,
    onLostPointerCapture(e: StageEvent) { if (touches.current.has(e.pointerId)) cancel() },
  } }
}

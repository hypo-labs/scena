import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { requestId } from '../request-id'
import { bindTarget, clampZoom, clippedBounds, intersects, line, lineEnds, rectFrom, worldBounds, worldPoint } from './geometry'
import type { Bounds, Camera, CanvasObject, Point } from './model'
import { containerId, frameContents, movingObjects, placeInFrame, reparentMoved, selectionUnit } from './structure'
import type { Tool } from './tools'

export type Attachment = { id: string, point: Point, revision?: string }
const inkTools = ['draw', 'rect', 'ellipse', 'diamond', 'line', 'arrow', 'connection', 'frame'] as const
type InkTool = typeof inkTools[number]

function isInkTool(tool: Tool): tool is InkTool {
  return inkTools.some(kind => kind === tool)
}

type Gesture = {
  pointer: number
  start: Point
  screenStart: Point
  moved: boolean
} & (
  | { kind: 'pan', camera: Camera }
  | { kind: 'move', objects: CanvasObject[], target: string }
  | { kind: 'move-pin', object: CanvasObject }
  | { kind: 'pick', target: string }
  | { kind: 'resize', object: CanvasObject }
  | { kind: 'endpoint', object: CanvasObject, end: 'start' | 'end', target?: string }
  | { kind: 'marquee', existing: string[] }
  | { kind: 'add-text', tool: 'note' | 'text', attachment?: Attachment }
  | { kind: 'add-thread', object?: CanvasObject }
  | { kind: 'ink', tool: InkTool, id: string, points: Point[], from?: string, to?: string, attachment?: Attachment }
  | { kind: 'erase', ids: Set<string>, point: Point }
)

type GestureOptions = {
  camera: Camera
  setCamera: (camera: Camera) => void
  objects: Map<string, CanvasObject>
  selection: string[]
  setSelection: (selection: string[]) => void
  tool: Tool
  canEdit: boolean
  canComment: boolean
  space: boolean
  addText: (kind: 'note' | 'text', point: Point, attachment?: Attachment) => void
  addThread: (point: Point, object?: CanvasObject) => void
  moveThread: (object: CanvasObject, position: Point) => void
  commit: (objects: CanvasObject[]) => void
  erase: (ids: string[]) => void
  cursor: (point?: Point) => void
  interrupt: () => void
  revision: (id: string) => string | undefined
  conflict: () => void
  activate: (object: CanvasObject) => void
  created: (tool: Tool) => void
}

const defaultShape = { w: 160, h: 100 }

function bindsEnds(kind: CanvasObject['kind'] | Tool) {
  return kind === 'arrow' || kind === 'connection'
}

// Rebuild a line after one end moves. Bound ends keep their target and are
// drawn against it, so the stored point is only the fallback position.
export function moveEnd(object: CanvasObject, end: 'start' | 'end', point: Point, target: string | undefined, objects: Map<string, CanvasObject>): CanvasObject {
  const bounds = worldBounds(object, objects)
  const [a, b] = lineEnds(object, bounds, objects)
  const start = end === 'start' ? point : a
  const finish = end === 'end' ? point : b
  const binds = bindsEnds(object.kind)
  const from = !binds ? undefined : end === 'start' ? target : object.from
  const to = !binds ? undefined : end === 'end' ? target : object.to
  const box = rectFrom(start, finish)
  // A bound line cannot belong to a frame, so it switches to world coordinates.
  const frame = from || to ? undefined : object.frame
  const offset = frame || object.anchor ? { x: bounds.x - object.x, y: bounds.y - object.y } : { x: 0, y: 0 }
  return { ...object, from, to, frame, x: box.x - offset.x, y: box.y - offset.y, w: box.w, h: box.h,
    points: [[start.x - box.x, start.y - box.y], [finish.x - box.x, finish.y - box.y]] }
}

function localPoint(event: ReactPointerEvent<HTMLElement>): Point {
  const bounds = event.currentTarget.getBoundingClientRect()
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
}

function constrain(active: Gesture, end: Point, shift: boolean) {
  if (!shift || active.kind !== 'ink') return end
  const dx = end.x - active.start.x
  const dy = end.y - active.start.y
  if (['rect', 'ellipse', 'diamond'].includes(active.tool)) {
    const side = Math.max(Math.abs(dx), Math.abs(dy))
    return { x: active.start.x + (dx < 0 ? -side : side), y: active.start.y + (dy < 0 ? -side : side) }
  }
  if (active.tool !== 'line' && active.tool !== 'arrow') return end
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  const length = Math.hypot(dx, dy)
  return { x: active.start.x + length * Math.cos(angle), y: active.start.y + length * Math.sin(angle) }
}

function mark(gesture: Extract<Gesture, { kind: 'ink' }>, end: Point, to?: string, attach = false): CanvasObject {
  const { id, start, from, tool, attachment } = gesture
  const bounds = rectFrom(start, end)
  if (tool === 'frame') return { id, kind: tool, ...bounds, w: Math.max(48, bounds.w), h: Math.max(40, bounds.h), text: 'Frame' }
  const xOffset = attach && attachment && tool !== 'arrow' && tool !== 'connection' ? attachment.point.x : 0
  const yOffset = attach && attachment && tool !== 'arrow' && tool !== 'connection' ? attachment.point.y : 0
  const anchor = attach && tool !== 'arrow' && tool !== 'connection' ? attachment?.id : undefined
  const revision = attach ? attachment?.revision : undefined
  if (tool === 'draw') {
    const points = gesture.points.length ? gesture.points : [start]
    const x = Math.min(...points.map(point => point.x)) - 3
    const y = Math.min(...points.map(point => point.y)) - 3
    const w = Math.max(...points.map(point => point.x)) - x + 3
    const h = Math.max(...points.map(point => point.y)) - y + 3
    return { id, kind: tool, x: x - xOffset, y: y - yOffset, w, h, anchor, revision, points: points.map(point => [point.x - x, point.y - y]) }
  }
  if (tool === 'rect' || tool === 'ellipse' || tool === 'diamond') {
    return { id, kind: tool, ...bounds, x: bounds.x - xOffset, y: bounds.y - yOffset, anchor, revision }
  }
  return {
    id, kind: tool, ...bounds, x: bounds.x - xOffset, y: bounds.y - yOffset, anchor, from, to, revision,
    points: [[start.x - bounds.x, start.y - bounds.y], [end.x - bounds.x, end.y - bounds.y]],
  }
}

function draftMove(gesture: Extract<Gesture, { kind: 'move' | 'resize' }>, end: Point) {
  const dx = end.x - gesture.start.x
  const dy = end.y - gesture.start.y
  if (gesture.kind === 'resize') {
    const { object } = gesture
    const minimum = object.kind === 'artifact' ? [180, 100] as const : object.kind === 'frame' ? [48, 40] as const : [32, 28] as const
    return [{ ...object, w: Math.max(minimum[0], object.w + dx), h: Math.max(minimum[1], object.h + dy) }]
  }
  return gesture.objects.map(object => ({ ...object, x: object.x + dx, y: object.y + dy }))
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
  const [a, b] = touches.values()
  if (!a || !b) return
  return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.max(1, distance(a, b)) }
}

export function useCanvasGestures(options: GestureOptions) {
  const { camera, setCamera, objects, selection, setSelection, tool, canEdit, canComment,
    space, addText, addThread, moveThread, commit, erase, cursor, interrupt, revision, conflict, activate, created } = options
  const gesture = useRef<Gesture>(undefined)
  const lastClick = useRef<{ id?: string, at: number, point: Point }>(undefined)
  const touches = useRef(new Map<number, Point>())
  const pinch = useRef<{ camera: Camera, center: Point, distance: number }>(undefined)
  const [connectFrom, setConnectFrom] = useState<string>()
  const [markDraft, setMarkDraft] = useState<CanvasObject>()
  const [objectDraft, setObjectDraft] = useState<CanvasObject[]>([])
  const [marquee, setMarquee] = useState<Bounds>()
  const [eraseDraft, setEraseDraft] = useState<string[]>([])
  const [dragging, setDragging] = useState(false)
  const [bindHint, setBindHint] = useState<string>()

  function clearGesture() {
    gesture.current = undefined
    setMarkDraft(undefined)
    setObjectDraft([])
    setMarquee(undefined)
    setEraseDraft([])
    setDragging(false)
    setBindHint(undefined)
  }

  function reset() {
    clearGesture()
    lastClick.current = undefined
    setConnectFrom(undefined)
  }

  function targetObject(target: Element | null) {
    const id = target?.closest<HTMLElement>('[data-object]')?.dataset.object
    return id && objects.get(id) || undefined
  }

  function edgeTarget(point: Point, ...exclude: (string | undefined)[]) {
    return bindTarget(point, objects, 10 / camera.zoom, new Set(exclude.filter(id => id !== undefined)))
  }

  function eraseThrough(active: Extract<Gesture, { kind: 'erase' }>, point: Point) {
    const previous = active.point
    const steps = Math.min(150, Math.max(1, Math.ceil(distance(previous, point) / 5)))
    const size = active.ids.size
    for (let step = 1; step <= steps; step++) {
      const x = previous.x + (point.x - previous.x) * step / steps
      const y = previous.y + (point.y - previous.y) * step / steps
      const target = document.elementFromPoint(x, y)
      const object = target?.closest('[data-ui]') ? undefined : targetObject(target)
      if (object && !['artifact', 'frame', 'thread'].includes(object.kind)) active.ids.add(object.id)
    }
    active.point = point
    if (size !== active.ids.size) setEraseDraft([...active.ids])
  }

  function attachmentFor(target: CanvasObject | undefined, point: Point): Attachment | undefined {
    const seen = new Set<string>()
    let object = target
    while (object && !seen.has(object.id)) {
      seen.add(object.id)
      if (object.kind === 'artifact') {
        const bounds = worldBounds(object, objects)
        if (intersects(bounds, { ...point, w: 0, h: 0 })) return { id: object.id, point: bounds, revision: revision(object.id) }
        return
      }
      object = object.anchor ? objects.get(object.anchor) : undefined
    }
  }

  function start(event: ReactPointerEvent<HTMLElement>) {
    if (!(event.target instanceof Element) || (event.button !== 0 && event.button !== 1)) return
    const pin = event.button === 0 ? event.target.closest<HTMLButtonElement>('.canvas-pin[data-movable]') : null
    if (!pin && event.target.closest('[data-ui]')) return
    if (!pin) interrupt()
    const screenStart = localPoint(event)
    const start = worldPoint(screenStart, camera)
    cursor(start)
    if (event.pointerType === 'touch') {
      touches.current.set(event.pointerId, screenStart)
      event.currentTarget.setPointerCapture(event.pointerId)
      const pair = pinchData(touches.current)
      if (pair) {
        if (pin) interrupt()
        clearGesture()
        pinch.current = { ...pair, camera }
        return
      }
    }
    const base = { pointer: event.pointerId, start, screenStart, moved: false }
    const object = targetObject(event.target)
    const attachment = attachmentFor(object, start)
    const pan = tool === 'hand' || space || event.button === 1
    const handle = event.button === 0 && canEdit && !pan ? event.target.closest<HTMLElement>('[data-endpoint]') : null
    const handled = handle && objects.get(handle.dataset.object ?? '')
    if (handled && line(handled)) {
      const end = handle.dataset.endpoint === 'start' ? 'start' : 'end'
      gesture.current = { ...base, kind: 'endpoint', object: handled, end, target: end === 'start' ? handled.from : handled.to }
    } else if (pin && object?.kind === 'thread') {
      pin.focus({ preventScroll: true })
      gesture.current = { ...base, kind: 'move-pin', object }
    } else if (pan) gesture.current = { ...base, kind: 'pan', camera }
    else if (canEdit && tool === 'eraser') {
      const point = { x: event.clientX, y: event.clientY }
      const active = { ...base, kind: 'erase', point, ids: new Set<string>() } as const
      eraseThrough(active, point)
      gesture.current = active
    }
    else if ((tool === 'note' || tool === 'text') && canEdit) {
      gesture.current = { ...base, kind: 'add-text', tool, attachment }
    } else if (tool === 'thread' && canComment) {
      gesture.current = { ...base, kind: 'add-thread', object: object && !line(object) && object.kind !== 'thread' ? object : undefined }
    } else if (canEdit && isInkTool(tool)) {
      const anchor = bindsEnds(tool) ? edgeTarget(start) : undefined
      if (tool === 'connection' && connectFrom && anchor && connectFrom !== anchor.id) {
        const previous = objects.get(connectFrom)
        if (previous) {
          const from = worldBounds(previous, objects)
          const connection = mark({ ...base, kind: 'ink', id: requestId(), points: [], tool, start: from, from: connectFrom,
            attachment: attachmentFor(previous, from) }, start, anchor.id, true)
          commit([connection])
          setSelection([connection.id])
        }
        reset()
        return
      }
      if (tool === 'connection' && !anchor) {
        reset()
        return
      }
      gesture.current = { ...base, kind: 'ink', tool, id: requestId(), points: [start], attachment: tool === 'frame' ? undefined : attachment,
        from: anchor?.id }
    } else if (object && event.target.closest('[data-resize]') && canEdit) {
      gesture.current = { ...base, kind: 'resize', object }
    } else if (object) {
      const deep = event.ctrlKey || event.metaKey
      const unit = selectionUnit(object.id, objects, deep)
      const selected = event.shiftKey
        ? unit.every(id => selection.includes(id)) ? selection.filter(id => !unit.includes(id)) : [...new Set([...selection, ...unit])]
        : !deep && unit.every(id => selection.includes(id)) ? selection : unit
      setSelection(selected)
      if (canEdit && selected.includes(object.id)) {
        const moving = movingObjects(selected, objects).filter(item => item.kind !== 'thread')
        gesture.current = { ...base, kind: 'move', objects: moving, target: object.id }
      } else gesture.current = { ...base, kind: 'pick', target: object.id }
    } else {
      if (!event.shiftKey) setSelection([])
      gesture.current = { ...base, kind: 'marquee', existing: event.shiftKey ? selection : [] }
    }
    if (gesture.current) {
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
    }
  }

  function move(event: ReactPointerEvent<HTMLElement>) {
    const point = localPoint(event)
    const world = worldPoint(point, camera)
    cursor(world)
    if (touches.current.has(event.pointerId)) touches.current.set(event.pointerId, point)
    if (pinch.current) {
      const pair = pinchData(touches.current)
      if (!pair) return
      const before = pinch.current
      const anchor = worldPoint(before.center, before.camera)
      const zoom = clampZoom(before.camera.zoom * pair.distance / before.distance)
      setCamera({ x: anchor.x - pair.center.x / zoom, y: anchor.y - pair.center.y / zoom, zoom })
      return
    }
    const active = gesture.current
    if (!active && canEdit && bindsEnds(tool) && event.pointerType !== 'touch') {
      setBindHint(edgeTarget(world)?.id)
      return
    }
    if (!active || active.pointer !== event.pointerId) return
    const wasMoved = active.moved
    active.moved ||= distance(point, active.screenStart) > 3
    if (!active.moved && active.kind !== 'ink' && active.kind !== 'erase') return
    if (active.kind === 'add-text' || active.kind === 'add-thread' || active.kind === 'pick') return
    setDragging(true)
    switch (active.kind) {
      case 'pan':
        setCamera({ x: active.camera.x - (point.x - active.screenStart.x) / active.camera.zoom,
          y: active.camera.y - (point.y - active.screenStart.y) / active.camera.zoom, zoom: active.camera.zoom })
        break
      case 'move':
      case 'resize':
        setObjectDraft(draftMove(active, world))
        break
      case 'move-pin':
        if (!canEdit) return clearGesture()
        if (!wasMoved) interrupt()
        setObjectDraft([{ ...active.object, ...pinPosition(active, world, objects) }])
        break
      case 'endpoint': {
        const { object, end } = active
        const other = end === 'start' ? object.to : object.from
        active.target = bindsEnds(object.kind) ? edgeTarget(world, object.id, other)?.id : undefined
        setBindHint(active.target)
        setObjectDraft([moveEnd(object, end, world, active.target, objects)])
        break
      }
      case 'marquee':
        setMarquee(rectFrom(active.start, world))
        break
      case 'erase':
        eraseThrough(active, { x: event.clientX, y: event.clientY })
        break
      case 'ink':
        if (active.tool === 'draw' && active.points.length < 2048) {
          const points = event.nativeEvent.getCoalescedEvents?.() ?? []
          const bounds = event.currentTarget.getBoundingClientRect()
          for (const sample of points.length ? points : [event.nativeEvent]) {
            const next = worldPoint({ x: sample.clientX - bounds.left, y: sample.clientY - bounds.top }, camera)
            if (active.points.length < 2048 && distance(active.points.at(-1) ?? next, next) > 0.5 / camera.zoom) active.points.push(next)
          }
        }
        if (bindsEnds(active.tool)) {
          active.to = edgeTarget(world, active.from)?.id
          setBindHint(active.to ?? active.from)
        }
        setMarkDraft(mark(active, constrain(active, world, event.shiftKey), active.to))
    }
  }

  function finish(event: ReactPointerEvent<HTMLElement>) {
    touches.current.delete(event.pointerId)
    if (pinch.current) {
      if (!pinchData(touches.current)) pinch.current = undefined
      return
    }
    const active = gesture.current
    if (!active || active.pointer !== event.pointerId) return
    const point = localPoint(event)
    const end = constrain(active, worldPoint(point, camera), event.shiftKey)
    if (active.kind === 'move-pin') active.moved ||= distance(point, active.screenStart) > 3
    if (active.moved || active.kind !== 'move' && active.kind !== 'pick' && active.kind !== 'marquee') lastClick.current = undefined
    if (!active.moved && (active.kind === 'move' || active.kind === 'pick' || active.kind === 'marquee') &&
      !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      const previous = lastClick.current
      const at = performance.now()
      const id = active.kind === 'marquee' ? undefined : active.target
      const object = id ? objects.get(id) : undefined
      if (previous && previous.id === id && at - previous.at < 475 && distance(point, previous.point) < 7) {
        lastClick.current = undefined
        if (object) activate(object)
        else if (canEdit && tool === 'select') addText('text', active.start)
      } else lastClick.current = { id, at, point }
    }
    if (active.kind === 'move' || active.kind === 'resize') {
      if (active.moved) {
        const original = active.kind === 'move' ? active.objects : [active.object]
        const changes = draftMove(active, end)
        const translated = original.flatMap((before, index) => {
          const current = objects.get(before.id)
          const next = changes[index]
          if (!current || !next || containerId(current) !== containerId(before) || current.group !== before.group) return []
          if (active.kind === 'move' && current.x === before.x && current.y === before.y) {
            return [{ ...current, x: next.x, y: next.y }]
          }
          if (active.kind === 'resize' && current.w === before.w && current.h === before.h) {
            return [{ ...current, w: next.w, h: next.h }]
          }
          return []
        })
        if (translated.length === changes.length) commit(active.kind === 'move' ? reparentMoved(translated, objects) : translated)
        else conflict()
      }
    } else if (active.kind === 'endpoint') {
      const current = objects.get(active.object.id)
      if (active.moved && current) {
        const next = moveEnd(current, active.end, end, active.target, objects)
        if (next.kind === 'connection' && (!next.from || !next.to)) conflict()
        else commit([next])
      }
    } else if (active.kind === 'move-pin') {
      const current = objects.get(active.object.id)
      if (!active.moved && current) activate(current)
      else if (active.moved && canEdit) moveThread(active.object, pinPosition(active, end, objects))
    } else if (active.kind === 'add-text') {
      if (!active.moved) addText(active.tool, active.start, active.attachment)
    } else if (active.kind === 'add-thread') {
      if (!active.moved) addThread(active.start, active.object)
    } else if (active.kind === 'marquee' && active.moved) {
      const area = rectFrom(active.start, end)
      const found = Array.from(objects.values()).filter(object => {
        const bounds = clippedBounds(object, objects)
        if (!bounds) return false
        return object.kind !== 'frame' ? intersects(area, bounds) : area.x <= bounds.x && area.y <= bounds.y &&
          area.x + area.w >= bounds.x + bounds.w && area.y + area.h >= bounds.y + bounds.h
      }).flatMap(object => selectionUnit(object.id, objects, event.ctrlKey || event.metaKey))
      setSelection([...new Set([...active.existing, ...found])])
    } else if (active.kind === 'erase') {
      eraseThrough(active, { x: event.clientX, y: event.clientY })
      if (active.ids.size) erase([...active.ids])
    } else if (active.kind === 'ink') {
      if (active.from && !objects.has(active.from) || active.attachment && !objects.has(active.attachment.id)) {
        conflict()
        clearGesture()
        return
      }
      const to = bindsEnds(active.tool) ? edgeTarget(end, active.from)?.id : undefined
      const shape = active.tool === 'rect' || active.tool === 'ellipse' || active.tool === 'diamond'
      if (active.tool === 'connection' && active.from && !to) {
        setConnectFrom(active.from)
      } else if (active.moved || active.tool === 'draw' || shape || active.tool === 'connection' && to) {
        // A click with a shape tool places a shape of the default size.
        const placed = active.moved || !shape ? active : { ...active,
          start: { x: active.start.x - defaultShape.w / 2, y: active.start.y - defaultShape.h / 2 } }
        const stop = active.moved || !shape ? end : { x: active.start.x + defaultShape.w / 2, y: active.start.y + defaultShape.h / 2 }
        const object = mark(placed, stop, to, true)
        if (object.kind === 'frame') commit([object, ...frameContents(object, objects)])
        else commit([placeInFrame(object, objects)])
        setSelection([object.id])
        setConnectFrom(undefined)
        if (active.tool !== 'draw') created(active.tool)
      }
    }
    clearGesture()
  }

  function cancel(event: ReactPointerEvent<HTMLElement>) {
    touches.current.delete(event.pointerId)
    if (!pinchData(touches.current)) pinch.current = undefined
    if (gesture.current?.pointer === event.pointerId) clearGesture()
  }

  return { start, move, finish, cancel, reset, markDraft, objectDraft, marquee, dragging, connectFrom, eraseDraft, bindHint }
}

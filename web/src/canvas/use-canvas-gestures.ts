import { useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { requestId } from '../request-id'
import { clampZoom, intersects, line, rectFrom, visibleBounds, worldBounds, worldPoint } from './geometry'
import type { Bounds, Camera, CanvasObject, Point } from './model'
import type { Tool } from './tools'

export type Attachment = { id: string, point: Point, revision?: string }

type Gesture = {
  pointer: number
  start: Point
  screenStart: Point
  moved: boolean
} & (
  | { kind: 'pan', camera: Camera }
  | { kind: 'move', objects: CanvasObject[], target: string }
  | { kind: 'pick', target: string }
  | { kind: 'resize', object: CanvasObject }
  | { kind: 'marquee', existing: string[] }
  | { kind: 'add-text', tool: 'note' | 'text', attachment?: Attachment }
  | { kind: 'add-thread', object?: CanvasObject }
  | { kind: 'ink', tool: 'draw' | 'rect' | 'ellipse' | 'arrow' | 'connection', id: string, points: Point[], from?: string, attachment?: Attachment }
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
  commit: (objects: CanvasObject[]) => void
  cursor: (point?: Point) => void
  interrupt: () => void
  revision: (id: string) => string | undefined
  conflict: () => void
  activate: (object: CanvasObject) => void
}

function localPoint(event: ReactPointerEvent<HTMLElement>): Point {
  const bounds = event.currentTarget.getBoundingClientRect()
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top }
}

function mark(gesture: Extract<Gesture, { kind: 'ink' }>, end: Point, to?: string, attach = false): CanvasObject {
  const { id, start, from, tool, attachment } = gesture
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
  const bounds = rectFrom(start, end)
  if (tool === 'rect' || tool === 'ellipse') {
    return { id, kind: tool, ...bounds, x: bounds.x - xOffset, y: bounds.y - yOffset, anchor, revision }
  }
  return {
    id, kind: tool, ...bounds, from, to, revision,
    points: [[start.x - bounds.x, start.y - bounds.y], [end.x - bounds.x, end.y - bounds.y]],
  }
}

function draftMove(gesture: Extract<Gesture, { kind: 'move' | 'resize' }>, end: Point) {
  const dx = end.x - gesture.start.x
  const dy = end.y - gesture.start.y
  if (gesture.kind === 'resize') {
    const { object } = gesture
    const minimum = object.kind === 'artifact' ? [180, 100] as const : [32, 28] as const
    return [{ ...object, w: Math.max(minimum[0], object.w + dx), h: Math.max(minimum[1], object.h + dy) }]
  }
  return gesture.objects.map(object => ({ ...object, x: object.x + dx, y: object.y + dy }))
}

function distance(a: Point, b: Point) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function pinchData(touches: Map<number, Point>) {
  const [a, b] = touches.values()
  if (!a || !b) return
  return { center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, distance: Math.max(1, distance(a, b)) }
}

function hasSelectedAnchor(object: CanvasObject, selected: string[], objects: Map<string, CanvasObject>) {
  let anchor = object.anchor
  const seen = new Set([object.id])
  while (anchor && !seen.has(anchor)) {
    if (selected.includes(anchor)) return true
    seen.add(anchor)
    anchor = objects.get(anchor)?.anchor
  }
  return false
}

export function useCanvasGestures(options: GestureOptions) {
  const { camera, setCamera, objects, selection, setSelection, tool, canEdit, canComment,
    space, addText, addThread, commit, cursor, interrupt, revision, conflict, activate } = options
  const gesture = useRef<Gesture>(undefined)
  const lastClick = useRef<{ id: string, at: number, point: Point }>(undefined)
  const touches = useRef(new Map<number, Point>())
  const pinch = useRef<{ camera: Camera, center: Point, distance: number }>(undefined)
  const [connectFrom, setConnectFrom] = useState<string>()
  const [markDraft, setMarkDraft] = useState<CanvasObject>()
  const [objectDraft, setObjectDraft] = useState<CanvasObject[]>([])
  const [marquee, setMarquee] = useState<Bounds>()
  const [dragging, setDragging] = useState(false)

  function clearGesture() {
    gesture.current = undefined
    setMarkDraft(undefined)
    setObjectDraft([])
    setMarquee(undefined)
    setDragging(false)
  }

  function reset() {
    clearGesture()
    setConnectFrom(undefined)
  }

  function targetObject(target: Element | null) {
    const id = target?.closest<HTMLElement>('[data-object]')?.dataset.object
    return id && objects.get(id) || undefined
  }

  function edgeTarget(target: Element | null) {
    const object = targetObject(target)
    return object && !line(object) && object.kind !== 'thread' ? object : undefined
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
    if (!(event.target instanceof Element) || event.target.closest('[data-ui]') ||
      (event.button !== 0 && event.button !== 1)) return
    interrupt()
    const screenStart = localPoint(event)
    const start = worldPoint(screenStart, camera)
    cursor(start)
    if (event.pointerType === 'touch') {
      touches.current.set(event.pointerId, screenStart)
      event.currentTarget.setPointerCapture(event.pointerId)
      const pair = pinchData(touches.current)
      if (pair) {
        clearGesture()
        pinch.current = { ...pair, camera }
        return
      }
    }
    const base = { pointer: event.pointerId, start, screenStart, moved: false }
    const object = targetObject(event.target)
    const attachment = attachmentFor(object, start)
    const pan = tool === 'hand' || space || event.button === 1
    if (pan) gesture.current = { ...base, kind: 'pan', camera }
    else if ((tool === 'note' || tool === 'text') && canEdit) {
      gesture.current = { ...base, kind: 'add-text', tool, attachment }
    } else if (tool === 'thread' && canComment) {
      gesture.current = { ...base, kind: 'add-thread', object: object && !line(object) && object.kind !== 'thread' ? object : undefined }
    } else if (canEdit && (tool === 'draw' || tool === 'rect' || tool === 'ellipse' || tool === 'arrow' || tool === 'connection')) {
      const anchor = edgeTarget(event.target)
      if (tool === 'connection' && connectFrom && anchor && connectFrom !== anchor.id) {
        const previous = objects.get(connectFrom)
        if (previous) {
          const from = worldBounds(previous, objects)
          commit([mark({ ...base, kind: 'ink', id: requestId(), points: [], tool, start: from, from: connectFrom,
            attachment: attachmentFor(previous, from) }, start, anchor.id, true)])
        }
        reset()
        return
      }
      if (tool === 'connection' && !anchor) {
        reset()
        return
      }
      gesture.current = { ...base, kind: 'ink', tool, id: requestId(), points: [start], attachment,
        from: tool === 'arrow' || tool === 'connection' ? anchor?.id : undefined }
    } else if (object && event.target.closest('[data-resize]') && canEdit) {
      gesture.current = { ...base, kind: 'resize', object }
    } else if (object) {
      const selected = event.shiftKey
        ? selection.includes(object.id) ? selection.filter(id => id !== object.id) : [...selection, object.id]
        : selection.includes(object.id) ? selection : [object.id]
      setSelection(selected)
      if (canEdit && selected.includes(object.id)) {
        const moving = selected.flatMap(id => {
          const item = objects.get(id)
          return item && !hasSelectedAnchor(item, selected, objects) ? [item] : []
        })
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
    if (!active || active.pointer !== event.pointerId) return
    active.moved ||= distance(point, active.screenStart) > 3
    if (!active.moved && active.kind !== 'ink') return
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
      case 'marquee':
        setMarquee(rectFrom(active.start, world))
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
        setMarkDraft(mark(active, world))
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
    const end = worldPoint(point, camera)
    if (active.moved) lastClick.current = undefined
    if (!active.moved && (active.kind === 'move' || active.kind === 'pick') && !event.shiftKey) {
      const previous = lastClick.current
      const at = performance.now()
      const object = objects.get(active.target)
      if (object && previous?.id === active.target && at - previous.at < 475 && distance(point, previous.point) < 7) {
        lastClick.current = undefined
        activate(object)
      } else lastClick.current = { id: active.target, at, point }
    }
    if (active.kind === 'move' || active.kind === 'resize') {
      if (active.moved) {
        const original = active.kind === 'move' ? active.objects : [active.object]
        const changes = draftMove(active, end)
        const translated = original.flatMap((before, index) => {
          const current = objects.get(before.id)
          const next = changes[index]
          if (!current || !next || current.anchor !== before.anchor) return []
          if (active.kind === 'move' && current.x === before.x && current.y === before.y) {
            return [{ ...current, x: next.x, y: next.y }]
          }
          if (active.kind === 'resize' && current.w === before.w && current.h === before.h) {
            return [{ ...current, w: next.w, h: next.h }]
          }
          return []
        })
        if (translated.length === changes.length) commit(translated)
        else conflict()
      }
    } else if (active.kind === 'add-text') {
      if (!active.moved) addText(active.tool, active.start, active.attachment)
    } else if (active.kind === 'add-thread') {
      if (!active.moved) addThread(active.start, active.object)
    } else if (active.kind === 'marquee' && active.moved) {
      const area = rectFrom(active.start, end)
      const found = Array.from(objects.values()).filter(object => intersects(area, visibleBounds(object, objects))).map(object => object.id)
      setSelection([...new Set([...active.existing, ...found])])
    } else if (active.kind === 'ink') {
      if (active.from && !objects.has(active.from) || active.attachment && !objects.has(active.attachment.id)) {
        conflict()
        clearGesture()
        return
      }
      const anchor = edgeTarget(document.elementFromPoint(event.clientX, event.clientY))
      const to = anchor && anchor.id !== active.from ? anchor.id : undefined
      if (active.tool === 'connection' && active.from && !to) {
        setConnectFrom(active.from)
      } else if (active.moved || active.tool === 'draw' || active.tool === 'connection' && to) {
        const object = mark(active, end, active.tool === 'connection' || active.tool === 'arrow' ? to : undefined, true)
        commit([object])
        setSelection([object.id])
        setConnectFrom(undefined)
      }
    }
    clearGesture()
  }

  function cancel(event: ReactPointerEvent<HTMLElement>) {
    touches.current.delete(event.pointerId)
    if (!pinchData(touches.current)) pinch.current = undefined
    if (gesture.current?.pointer === event.pointerId) clearGesture()
  }

  return { start, move, finish, cancel, reset, markDraft, objectDraft, marquee, dragging, connectFrom }
}

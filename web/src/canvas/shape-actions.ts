import { clippedBounds, intersects, labelBounds, line, visibleBounds, worldBounds } from './geometry'
import type { CanvasObject, ObjectStyle } from './model'
import { requestId } from '../request-id'
import { deletionChanges, placeInFrame } from './structure'

const geometricKinds = ['rect', 'ellipse', 'diamond'] as const
export type GeometricKind = typeof geometricKinds[number]
export function isGeometric(object: CanvasObject) {
  return geometricKinds.some(kind => kind === object.kind)
}

export function convertShape(object: CanvasObject, kind: GeometricKind): CanvasObject {
  if (!isGeometric(object) || object.locked) return object
  return { ...object, kind, pie: kind === 'ellipse' ? object.pie : undefined }
}

// Text lives inside its container in the native board model. Convert the
// placement in place so any arrows bound to the original ID remain attached.
export function wrapText(object: CanvasObject, kind: GeometricKind): CanvasObject {
  if (object.kind !== 'text' || object.locked) return object
  const pad = kind === 'diamond' ? 40 : kind === 'ellipse' ? 28 : 12
  return { ...object, kind, x: object.x - pad, y: object.y - pad, w: object.w + 2 * pad, h: object.h + 2 * pad,
    style: { ...object.style, align: object.style?.align ?? 'center', vertical_align: object.style?.vertical_align ?? 'middle' } }
}

export function unwrapText(object: CanvasObject): CanvasObject {
  if (!isGeometric(object) || !object.text || object.locked) return object
  const style = object.style
  return { ...object, kind: 'text', pie: undefined, filled: undefined, dashed: undefined, stroke: undefined,
    color: style?.text_color ?? object.color,
    style: { font: style?.font, font_name: style?.font_name, align: style?.align, vertical_align: style?.vertical_align,
      text_color: style?.text_color, opacity: style?.opacity, auto_resize: style?.auto_resize } }
}

function labelStyle(object: CanvasObject): ObjectStyle {
  const style = object.style
  return { font: style?.font, font_name: style?.font_name, text_color: style?.text_color ?? object.color,
    align: style?.align, vertical_align: style?.vertical_align, auto_resize: style?.auto_resize }
}

export function bindTextToShape(items: CanvasObject[], objects: Map<string, CanvasObject>) {
  if (items.length !== 2 || items.some(item => item.locked)) return
  const text = items.find(item => item.kind === 'text')
  const shape = items.find(item => isGeometric(item) || line(item))
  if (!text?.text || !shape || shape.text || text.link && shape.link && text.link !== shape.link) return
  const patch = deletionChanges([text.id], objects)
  // Any additional dependent drawing would be deleted by a normal removal.
  // Keep it and require its attachment to be resolved before merging IDs.
  if (patch.remove.length !== 1) return
  const linked = new Map(patch.put.map(item => [item.id, item]))
  for (const item of objects.values()) {
    if (item.id !== text.id && item.id !== shape.id && item.link === '#' + text.id) {
      linked.set(item.id, { ...linked.get(item.id) ?? item, link: '#' + shape.id })
    }
  }
  const bound: CanvasObject = { ...linked.get(shape.id) ?? shape, text: text.text, font_size: text.font_size,
    link: shape.link === '#' + text.id ? undefined : shape.link ?? text.link,
    style: { ...shape.style, ...labelStyle(text), align: text.style?.align ?? 'center', vertical_align: text.style?.vertical_align ?? 'middle' } }
  if (bound.link === '#' + bound.id || bound.link === '#' + text.id) bound.link = undefined
  linked.delete(shape.id)
  return { put: [bound, ...linked.values()], remove: [text.id], selection: [bound.id] }
}

export function unbindShapeText(shape: CanvasObject, objects: Map<string, CanvasObject>) {
  if (shape.locked || !shape.text || !(isGeometric(shape) || line(shape))) return
  const bounds = labelBounds(shape, objects)
  const text = placeInFrame({ id: requestId(), kind: 'text', ...bounds, w: Math.max(40, bounds.w), h: Math.max(40, bounds.h),
    text: shape.text, font_size: shape.font_size, style: labelStyle(shape), reveal_step: shape.reveal_step }, objects)
  return { put: [{ ...shape, text: undefined }, text], selection: [text.id] }
}

export type Appearance = Pick<CanvasObject, 'color' | 'filled' | 'dashed' | 'stroke' | 'font_size' | 'style'>

export function copyAppearance(object: CanvasObject): Appearance {
  const { color, filled, dashed, stroke, font_size, style } = object
  return { color, filled, dashed, stroke, font_size, style: style && { ...style } }
}

export function pasteAppearance(object: CanvasObject, appearance: Appearance): CanvasObject {
  if (object.locked || ['artifact', 'canvas', 'frame', 'thread'].includes(object.kind)) return object
  const style: ObjectStyle = { ...appearance.style }
  if (object.kind !== 'draw') delete style.pressure
  if (!line(object)) {
    delete style.route
    delete style.start_head
    delete style.end_head
    delete style.label_position
  }
  return { ...object, ...appearance, style }
}

export function flowchartNext(source: CanvasObject, direction: 'left' | 'right' | 'up' | 'down', objects: Map<string, CanvasObject>) {
  const start = visibleBounds(source, objects)
  const horizontal = direction === 'left' || direction === 'right'
  const sign = direction === 'left' || direction === 'up' ? -1 : 1
  const linked = new Set<string>()
  for (const edge of objects.values()) {
    if (edge.from === source.id && edge.to) linked.add(edge.to)
    if (edge.to === source.id && edge.from) linked.add(edge.from)
  }
  const candidates = [...objects.values()].flatMap(item => {
    if (item.id === source.id || item.locked || (!isGeometric(item) && !linked.has(item.id))) return []
    const next = clippedBounds(item, objects)
    if (!next) return []
    const dx = next.x + next.w / 2 - start.x - start.w / 2
    const dy = next.y + next.h / 2 - start.y - start.h / 2
    const along = sign * (horizontal ? dx : dy)
    const across = Math.abs(horizontal ? dy : dx)
    if (along <= 0) return []
    const inLine = across < (horizontal ? start.h + next.h : start.w + next.w) / 2
    const beyond = along >= (horizontal ? start.w : start.h) / 2
    const connected = linked.has(item.id)
    const tier = inLine ? 0 : connected && beyond ? 1 : across <= along ? 2 : beyond ? 3 : 4
    return tier === 4 ? [] : [{ id: item.id, tier, distance: Math.hypot(dx, dy), across, connected, x: next.x, y: next.y }]
  })
  candidates.sort((a, b) => a.tier - b.tier || Math.round(a.distance / 2) - Math.round(b.distance / 2) || Number(b.connected) - Number(a.connected) || a.across - b.across || a.y - b.y || a.x - b.x)
  return candidates[0]?.id
}

export function flowchartSibling(source: CanvasObject, direction: 'left' | 'right' | 'up' | 'down', objects: Map<string, CanvasObject>) {
  if (!isGeometric(source) || source.locked) return
  const bounds = worldBounds(source, objects)
  const horizontal = direction === 'left' || direction === 'right'
  const sign = direction === 'left' || direction === 'up' ? -1 : 1
  const step = (horizontal ? bounds.w : bounds.h) + 90
  let x = bounds.x + (horizontal ? sign * step : 0)
  let y = bounds.y + (horizontal ? 0 : sign * step)
  const obstacles = [...objects.values()].filter(item => item.id !== source.id && item.kind !== 'frame' &&
    item.kind !== 'thread' && !line(item)).map(item => visibleBounds(item, objects))
  for (let i = 0; i < 12 && obstacles.some(item => intersects(item, { x, y, w: bounds.w, h: bounds.h })); i++) {
    if (horizontal) x += sign * step
    else y += sign * step
  }
  if (obstacles.some(item => intersects(item, { x, y, w: bounds.w, h: bounds.h }))) return
  const sibling = placeInFrame({ ...source, id: requestId(), x, y, text: undefined, anchor: undefined, frame: undefined,
    group: undefined, groups: undefined, revision: undefined, locked: undefined, link: undefined }, objects)
  const start = { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 }
  const end = { x: x + bounds.w / 2, y: y + bounds.h / 2 }
  const left = Math.min(start.x, end.x)
  const top = Math.min(start.y, end.y)
  const arrow: CanvasObject = {
    id: requestId(), kind: 'arrow', x: left, y: top, w: Math.abs(start.x - end.x), h: Math.abs(start.y - end.y),
    points: [[start.x - left, start.y - top], [end.x - left, end.y - top]], from: source.id, to: sibling.id,
    color: source.color, stroke: source.stroke, style: { route: 'elbow', roughness: source.style?.roughness },
  }
  return { objects: [sibling, arrow], selection: [sibling.id] }
}

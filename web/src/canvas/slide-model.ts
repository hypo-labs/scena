import { clippingFrame, worldBounds } from './geometry'
import type { CanvasObject } from './model'

export function orderedSlides(objects: CanvasObject[], includeSkipped = false) {
  return objects.filter(object => object.kind === 'frame' && !object.slide_template && (includeSkipped || !object.slide_skip))
    .sort((a, b) => (a.slide_order ?? Infinity) - (b.slide_order ?? Infinity) ||
      a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
}

export function slideContents(frame: CanvasObject, objects: CanvasObject[]) {
  const byId = new Map(objects.map(object => [object.id, object]))
  // Resolve parent chains even for bound edges, which have no clip of their own.
  function belongs(object: CanvasObject) {
    if (object.kind === 'frame' || object.kind === 'thread') return false
    let parent = object.anchor ?? object.frame
    const seen = new Set([object.id])
    while (parent && !seen.has(parent)) {
      if (parent === frame.id) return true
      seen.add(parent)
      const parentObject = byId.get(parent)
      parent = parentObject?.anchor ?? parentObject?.frame
    }
    return false
  }
  const children = objects.filter(belongs)
  const ids = new Set(children.map(object => object.id))
  for (const object of objects) {
    if (!ids.has(object.id) && object.from && object.to && ids.has(object.from) && ids.has(object.to)) children.push(object)
  }
  return children
}

export function revealSteps(objects: CanvasObject[]) {
  return [...new Set(objects.flatMap(object => object.reveal_step ? [object.reveal_step] : []))].sort((a, b) => a - b)
}

export function visibleSlideContents(frame: CanvasObject, objects: CanvasObject[], step: number) {
  const contents = slideContents(frame, objects)
  const byId = new Map(contents.map(object => [object.id, object]))
  function visible(object: CanvasObject, seen: Set<string>): boolean {
    if ((object.reveal_step ?? 0) > step || seen.has(object.id)) return false
    const next = new Set([...seen, object.id])
    return [object.anchor, object.from, object.to].every(id => {
      if (!id) return true
      const parent = byId.get(id)
      return !!parent && visible(parent, next)
    })
  }
  return contents.filter(object => visible(object, new Set()))
}

export function slideBounds(object: CanvasObject, frame: CanvasObject, objects: Map<string, CanvasObject>) {
  const bounds = worldBounds(object, objects)
  return { ...bounds, x: bounds.x - frame.x, y: bounds.y - frame.y }
}

export function slideContainer(object: CanvasObject, objects: Map<string, CanvasObject>) {
  if (object.kind === 'frame') return object
  return clippingFrame(object, objects)
}

export function slideTitle(frame: CanvasObject) {
  return frame.text?.trim() || 'Untitled slide'
}

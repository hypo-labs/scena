import { boundsOfPoints, center, rotatePoint, visibleBounds, worldBounds } from './geometry'
import type { Bounds, CanvasObject, Point } from './model'
import { movingObjects } from './structure'

export function transformRoots(ids: string[], objects: Map<string, CanvasObject>) {
  return movingObjects(ids, objects).filter(object => object.kind !== 'thread')
}

export function transformBounds(items: CanvasObject[], objects: Map<string, CanvasObject>): Bounds | undefined {
  if (items.length < 2) return
  return boundsOfPoints(items.flatMap(item => {
    const bounds = visibleBounds(item, objects)
    return [{ x: bounds.x, y: bounds.y }, { x: bounds.x + bounds.w, y: bounds.y + bounds.h }]
  }))
}

export function canRotate(items: CanvasObject[]) {
  return items.length > 0 && items.every(item => !['artifact', 'canvas', 'frame', 'thread'].includes(item.kind))
}

export function rotateSelection(items: CanvasObject[], bounds: Bounds, angle: number, objects: Map<string, CanvasObject>) {
  if (!canRotate(items)) return []
  const pivot = center(bounds)
  return items.map(object => {
    const before = worldBounds(object, objects)
    const moved = rotatePoint(center(before), pivot, angle)
    const x = object.x + moved.x - before.x - before.w / 2
    const y = object.y + moved.y - before.y - before.h / 2
    return { ...object, x, y, angle: ((object.angle ?? 0) + angle) % (2 * Math.PI) }
  })
}

export function resizeSelection(items: CanvasObject[], bounds: Bounds, direction: string, delta: Point,
  objects: Map<string, CanvasObject>, proportional = false, fromCenter = false) {
  const horizontal = direction.includes('w') ? -1 : direction.includes('e') ? 1 : 0
  const vertical = direction.includes('n') ? -1 : direction.includes('s') ? 1 : 0
  const multiplier = fromCenter ? 2 : 1
  let sx = horizontal ? Math.max(.05, 1 + delta.x * horizontal * multiplier / Math.max(1, bounds.w)) : 1
  let sy = vertical ? Math.max(.05, 1 + delta.y * vertical * multiplier / Math.max(1, bounds.h)) : 1
  // An anisotropic transform of a rotated object would need shear. Keep
  // rotated elements and their relative positions proportional.
  if (proportional || items.some(item => item.angle)) {
    const scale = !horizontal ? sy : !vertical ? sx :
      Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy
    sx = scale
    sy = scale
  }
  const pivot = fromCenter ? center(bounds) : {
    x: horizontal < 0 ? bounds.x + bounds.w : horizontal > 0 ? bounds.x : bounds.x + bounds.w / 2,
    y: vertical < 0 ? bounds.y + bounds.h : vertical > 0 ? bounds.y : bounds.y + bounds.h / 2,
  }
  // Maintain the minimum supported dimensions for every card.
  for (const item of items) {
    const minimum = item.kind === 'artifact' || item.kind === 'canvas' ? [180, 100] :
      item.kind === 'frame' ? [48, 40] : [0, 0]
    if (item.w) sx = Math.max(sx, minimum[0]! / item.w)
    if (item.h) sy = Math.max(sy, minimum[1]! / item.h)
  }
  if (proportional || items.some(item => item.angle)) sx = sy = Math.max(sx, sy)
  return items.map(object => {
    const before = worldBounds(object, objects)
    return { ...object, x: object.x + (before.x - pivot.x) * (sx - 1), y: object.y + (before.y - pivot.y) * (sy - 1),
      w: object.w * sx, h: object.h * sy, bend: object.bend && object.bend * Math.sqrt(sx * sy),
      points: object.points?.map(([x, y]) => [x * sx, y * sy] as [number, number]) }
  })
}

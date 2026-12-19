import { layerOrder, visibleBounds, worldBounds } from './geometry'
import type { Bounds, CanvasObject } from './model'
import { movingObjects } from './structure'

export type LayerAction = 'front' | 'back' | 'raise' | 'lower'
const transformable = new Set(['rect', 'ellipse', 'diamond', 'draw', 'line', 'arrow', 'connection', 'image', 'text', 'note', 'embed'])
function union(bounds: Bounds[]): Bounds {
  const x = Math.min(...bounds.map(item => item.x)), y = Math.min(...bounds.map(item => item.y))
  return { x, y, w: Math.max(...bounds.map(item => item.x + item.w)) - x, h: Math.max(...bounds.map(item => item.y + item.h)) - y }
}
function arrangementUnits(ids: string[], objects: Map<string, CanvasObject>) {
  const groups = new Map<string, CanvasObject[]>()
  for (const object of movingObjects(ids, objects)) {
    if (object.locked || object.kind === 'thread' || object.from || object.to) continue
    const key = object.group ? 'group:' + object.group : object.id
    const group = groups.get(key) ?? []
    group.push(object); groups.set(key, group)
  }
  return [...groups.values()].map(items => ({ items, bounds: union(items.map(item => visibleBounds(item, objects))) }))
}
export function arrangementCount(ids: string[], objects: Map<string, CanvasObject>) { return arrangementUnits(ids, objects).length }
export function alignObjects(ids: string[], objects: Map<string, CanvasObject>, axis: 'x' | 'y', fraction: number) {
  const units = arrangementUnits(ids, objects)
  if (units.length < 2) return []
  const size = axis === 'x' ? 'w' : 'h'
  const bounds = union(units.map(item => item.bounds))
  const target = bounds[axis] + bounds[size] * fraction
  return units.flatMap(unit => unit.items.map(item => ({ ...item, [axis]: item[axis] + target - unit.bounds[axis] - unit.bounds[size] * fraction })))
}
export function distributeObjects(ids: string[], objects: Map<string, CanvasObject>, axis: 'x' | 'y') {
  const size = axis === 'x' ? 'w' : 'h'
  const units = arrangementUnits(ids, objects).sort((a, b) => a.bounds[axis] - b.bounds[axis])
  if (units.length < 3) return []
  const end = units.at(-1)!.bounds[axis] + units.at(-1)!.bounds[size]
  const gap = (end - units[0]!.bounds[axis] - units.reduce((sum, entry) => sum + entry.bounds[size], 0)) / (units.length - 1)
  let position = units[0]!.bounds[axis]
  return units.flatMap(unit => {
    const delta = position - unit.bounds[axis]; position += unit.bounds[size] + gap
    return unit.items.map(item => ({ ...item, [axis]: item[axis] + delta }))
  })
}
export function reorderLayers(ids: string[], objects: Map<string, CanvasObject>, direction: LayerAction) {
  const selected = new Set(ids.filter(id => !objects.get(id)?.locked))
  const category = (object: CanvasObject) => ['artifact', 'canvas'].includes(object.kind) ? 1 : object.kind === 'image' ? 2 : ['note', 'text'].includes(object.kind) ? 4 : 3
  const ordered = [...objects.values()].filter(item => !['frame', 'thread'].includes(item.kind)).sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0) || category(a) - category(b) || layerOrder(a, b))
  if (direction === 'front' || direction === 'back') {
    const moving = ordered.filter(item => selected.has(item.id)), rest = ordered.filter(item => !selected.has(item.id))
    ordered.splice(0, ordered.length, ...(direction === 'front' ? [...rest, ...moving] : [...moving, ...rest]))
  } else {
    const reverse = direction === 'raise'
    for (let i = reverse ? ordered.length - 2 : 1; reverse ? i >= 0 : i < ordered.length; i += reverse ? -1 : 1) {
      const target = i + (reverse ? 1 : -1)
      if (selected.has(ordered[i]!.id) && !selected.has(ordered[target]!.id)) [ordered[i], ordered[target]] = [ordered[target]!, ordered[i]!]
    }
  }
  return ordered.flatMap((item, index) => item.layer === index ? [] : [{ ...item, layer: index }])
}
export function flipObjects(ids: string[], objects: Map<string, CanvasObject>, axis: 'x' | 'y') {
  const selected = movingObjects(ids, objects).filter(item => !item.locked && item.kind !== 'thread')
  if (!selected.length) return []
  const size = axis === 'x' ? 'w' : 'h'
  const box = union(selected.map(item => worldBounds(item, objects)))
  const middle = box[axis] + box[size] / 2
  return selected.map(item => {
    const bounds = worldBounds(item, objects)
    const delta = 2 * (middle - bounds[axis] - bounds[size] / 2)
    return { ...item, [axis]: item[axis] + delta, ...(transformable.has(item.kind) && (axis === 'x' ? { flip_x: !item.flip_x } : { flip_y: !item.flip_y })) }
  })
}

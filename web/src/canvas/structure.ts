import { requestId } from '../request-id'
import { boundsOfPoints, dependentIds, intersects, lineBend, lineVertices, visibleBounds, worldBounds } from './geometry'
import type { Bounds, CanvasObject, Point } from './model'

type Objects = Map<string, CanvasObject>

export function containerId(object: CanvasObject) {
  return object.anchor ?? object.frame
}

function ancestors(object: CanvasObject, objects: Objects) {
  const result: CanvasObject[] = []
  const seen = new Set([object.id])
  let next = containerId(object)
  while (next && !seen.has(next)) {
    const parent = objects.get(next)
    if (!parent) break
    seen.add(next)
    result.push(parent)
    next = containerId(parent)
  }
  return result
}

function containingFrame(object: CanvasObject, objects: Objects) {
  return ancestors(object, objects).find(parent => parent.kind === 'frame')
}

function contains(outer: Bounds, inner: Bounds) {
  return inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h
}

function union(bounds: Bounds[]): Bounds | undefined {
  if (!bounds.length) return
  const x = Math.min(...bounds.map(bounds => bounds.x))
  const y = Math.min(...bounds.map(bounds => bounds.y))
  return { x, y, w: Math.max(...bounds.map(bounds => bounds.x + bounds.w)) - x,
    h: Math.max(...bounds.map(bounds => bounds.y + bounds.h)) - y }
}

function canEnterFrame(object: CanvasObject) {
  return !object.anchor && !['frame', 'thread', 'connection'].includes(object.kind) && !object.from && !object.to
}

function setFrame(object: CanvasObject, target: CanvasObject | undefined, objects: Objects): CanvasObject {
  if (object.frame === target?.id) return object
  const { x, y } = worldBounds(object, objects)
  return { ...object, frame: target?.id, x: x - (target?.x ?? 0), y: y - (target?.y ?? 0) }
}

function frameForBounds(bounds: Bounds, objects: Objects) {
  // Prefer the smallest frame when frames overlap.
  return Array.from(objects.values()).filter(item => item.kind === 'frame' && contains(item, bounds))
    .sort((left, right) => left.w * left.h - right.w * right.h)[0]
}

export function placeInFrame(object: CanvasObject, objects: Objects, point?: Point) {
  if (!canEnterFrame(object)) return object
  const bounds = point ? { ...point, w: 0, h: 0 } : visibleBounds(object, objects)
  return setFrame(object, frameForBounds(bounds, objects), objects)
}

function members(id: string, objects: Objects): CanvasObject[] {
  const object = objects.get(id)
  if (!object) return []
  return object.group ? Array.from(objects.values()).filter(item => item.group === object.group) : [object]
}

export function selectionUnit(id: string, objects: Objects, deep = false) {
  return deep ? [id] : members(id, objects).map(item => item.id)
}

export function movingObjects(ids: string[], objects: Objects) {
  const selected = new Set(ids)
  return ids.flatMap(id => {
    const object = objects.get(id)
    return object && !object.locked && !ancestors(object, objects).some(parent => selected.has(parent.id)) ? [object] : []
  })
}

export function reparentMoved(moved: CanvasObject[], objects: Objects) {
  const latest = new Map(objects)
  for (const item of moved) latest.set(item.id, item)
  const movedIds = new Set(moved.map(item => item.id))
  const targets = new Map<string, CanvasObject | undefined>()
  return moved.map(object => {
    if (!canEnterFrame(object)) return object
    const unit = members(object.id, latest)
    const roots = movingObjects(unit.map(item => item.id), latest)
    if (unit.some(item => item.locked) || roots.some(item => !movedIds.has(item.id) || !canEnterFrame(item) || item.frame !== object.frame)) return object
    const key = object.group ? `group:${object.group}` : `object:${object.id}`
    if (!targets.has(key)) {
      const bounds = union(unit.map(item => visibleBounds(item, latest)))!
      const current = object.frame ? latest.get(object.frame) : undefined
      const candidate = frameForBounds(bounds, latest)
      const retained = current && intersects(bounds, current) ? current : undefined
      targets.set(key, current && contains(current, bounds) ? current : candidate ?? retained)
    }
    return setFrame(object, targets.get(key), latest)
  })
}

export function frameContents(frame: CanvasObject, objects: Objects) {
  const contents = new Map<string, CanvasObject>()
  for (const object of objects.values()) {
    if (!canEnterFrame(object) || object.locked || object.frame || contents.has(object.id)) continue
    const unit = members(object.id, objects)
    const roots = movingObjects(unit.map(item => item.id), objects)
    if (roots.some(item => !canEnterFrame(item) || item.frame) ||
      unit.some(item => !contains(frame, visibleBounds(item, objects)))) continue
    for (const item of roots) contents.set(item.id, setFrame(item, frame, objects))
  }
  return Array.from(contents.values())
}

// Resizing a frame moves its borders, so direct children retain their world
// positions if the origin changes. This also keeps anchored marks on cards
// from shifting with the frame's resized edge.
export function frameResizeDraft(changes: CanvasObject[], objects: Objects) {
  const resized = new Map(changes.filter(item => item.kind === 'frame' &&
    (item.x !== objects.get(item.id)?.x || item.y !== objects.get(item.id)?.y)).map(item => [item.id, item]))
  if (!resized.size) return changes
  const explicit = new Set(changes.map(item => item.id))
  const children = [...objects.values()].flatMap(object => {
    const frame = object.frame ? resized.get(object.frame) : undefined
    if (!frame || explicit.has(object.id)) return []
    const before = objects.get(frame.id)!
    return [{ ...object, x: object.x + before.x - frame.x, y: object.y + before.y - frame.y }]
  })
  return [...changes, ...children]
}

// Reevaluate frame ownership once at pointer release. A group keeps its
// existing frame as long as a member intersects it. Only complete unframed
// groups may enter a newly expanded frame.
export function resizeMembership(changes: CanvasObject[], objects: Objects) {
  const drafts = frameResizeDraft(changes, objects)
  const latest = new Map(objects)
  const result = new Map(drafts.map(item => [item.id, item]))
  for (const item of drafts) latest.set(item.id, item)
  const frames = changes.filter(item => item.kind === 'frame')
  const process = (frame: CanvasObject, existing: boolean) => {
    const handled = new Set<string>()
    for (const object of latest.values()) {
      if (!canEnterFrame(object) || handled.has(object.id) ||
        (existing ? object.frame !== frame.id : object.frame !== undefined)) continue
      const unit = members(object.id, latest)
      for (const item of unit) handled.add(item.id)
      const roots = unit.filter(item => !ancestors(item, latest).some(parent => unit.some(member => member.id === parent.id)))
      if (roots.some(item => !canEnterFrame(item) ||
        (existing ? item.frame !== frame.id : item.frame !== undefined))) continue
      const bounds = unit.map(item => visibleBounds(item, latest))
      const retain = existing ? bounds.some(bounds => intersects(frame, bounds)) :
        !unit.some(item => item.locked) && bounds.every(bounds => contains(frame, bounds))
      if (existing === retain) continue
      for (const root of roots) {
        const placed = setFrame(root, retain ? frame : undefined, latest)
        result.set(root.id, placed)
        latest.set(root.id, placed)
      }
    }
  }
  // Detach first, then adopt, so adjacent frames resized together can exchange
  // complete groups without depending on the board's object insertion order.
  for (const frame of frames) process(frame, true)
  for (const frame of frames.sort((a, b) => a.w * a.h - b.w * b.h)) process(frame, false)
  const moved = changes.filter(item => item.kind !== 'frame').map(item => result.get(item.id) ?? item)
  for (const item of reparentMoved(moved, latest)) result.set(item.id, item)
  return [...result.values()]
}

function frameCandidates(ids: string[], objects: Objects) {
  const selected = [...new Set(ids.flatMap(id => selectionUnit(id, objects)))].filter(id => objects.get(id)?.kind !== 'thread')
  const roots = movingObjects(selected, objects)
  if (!roots.length || roots.some(object => !canEnterFrame(object) || object.frame)) return
  return { roots, selected }
}

export function canWrap(ids: string[], objects: Objects) {
  return !!frameCandidates(ids, objects)
}

export function frameSelection(ids: string[], objects: Objects) {
  const candidates = frameCandidates(ids, objects)
  if (!candidates) return
  const { roots, selected } = candidates
  const bounds = union(selected.map(id => visibleBounds(objects.get(id)!, objects)))!
  const frame: CanvasObject = { id: requestId(), kind: 'frame', text: 'Frame',
    x: bounds.x - 32, y: bounds.y - 32, w: bounds.w + 64, h: bounds.h + 64 }
  return { frame, children: roots.map(object => setFrame(object, frame, objects)) }
}

export function canGroupSelection(ids: string[], objects: Objects) {
  const selected = ids.flatMap(id => {
    const object = objects.get(id)
    return object && object.kind !== 'frame' && object.kind !== 'thread' ? [object] : []
  })
  if (selected.length !== ids.length || selected.length < 2) return false
  const first = selected[0]!
  return selected.some(object => !object.group || object.group !== first.group) &&
    selected.every(object => containingFrame(object, objects)?.id === containingFrame(first, objects)?.id)
}

export function groupPath(object: CanvasObject) {
  return object.groups ?? (object.group ? [object.group] : [])
}

function groupFields(path: string[]) {
  return { group: path.at(-1), groups: path.length > 1 ? path : undefined }
}

export function remapGroupPaths(items: CanvasObject[]) {
  const counts = new Map<string, number>()
  const remapped = new Map<string, string>()
  for (const object of items) for (const group of groupPath(object)) {
    counts.set(group, (counts.get(group) ?? 0) + 1)
    if (counts.get(group) === 2) remapped.set(group, requestId())
  }
  return (object: CanvasObject) => groupFields(groupPath(object).flatMap(group => remapped.get(group) ?? []))
}

export function groupSelection(ids: string[], objects: Objects): CanvasObject[] {
  const all = [...new Set(ids.flatMap(id => selectionUnit(id, objects)))]
  if (!canGroupSelection(all, objects)) return []
  const group = requestId()
  if (all.some(id => groupPath(objects.get(id)!).length >= 32)) return []
  return all.map(id => {
    const object = objects.get(id)!
    return { ...object, ...groupFields([...groupPath(object), group]) }
  })
}

export function ungroupSelection(ids: string[], objects: Objects): CanvasObject[] {
  const groups = new Set(ids.map(id => objects.get(id)?.group).filter(Boolean))
  return Array.from(objects.values()).flatMap(object => object.group && groups.has(object.group) ? [{ ...object, ...groupFields(groupPath(object).slice(0, -1)) }] : [])
}

export function incrementLabel(text?: string) {
  if (!text) return text
  const match = /^(.*?)(\d+)(\s*)$/s.exec(text)
  if (match && match[2]!.length <= 128) {
    const number = (BigInt(match[2]!) + 1n).toString().padStart(match[2]!.length, '0')
    return match[1]! + number + match[3]!
  }
  const prefix = /^(\s*)(\d+|[A-Z]{1,2}|[a-z])([.)]\s+)/.exec(text)
  const suffix = /^(.*?)(?:^|(?<=\s))([A-Z]{1,2}|[a-z])(\s*)$/s.exec(text)
  const label = prefix?.[2] ?? suffix?.[2]
  if (!label || label.length > 128) return text
  let next: string
  if (/^\d+$/.test(label)) next = (BigInt(label) + 1n).toString().padStart(label.length, '0')
  else {
    const base = label === label.toUpperCase() ? 65 : 97
    let digits = label.toUpperCase().split('').map(letter => letter.charCodeAt(0) - 65)
    let index = digits.length - 1
    while (index >= 0 && digits[index] === 25) { digits[index--] = 0 }
    if (index < 0) digits = [0, ...digits]
    else digits[index] = digits[index]! + 1
    next = String.fromCharCode(...digits.map(digit => digit + base))
  }
  return prefix ? prefix[1]! + next + text.slice(prefix[1]!.length + label.length) : suffix![1]! + next + suffix![3]!
}

export function detachFromFrame(ids: string[], objects: Objects) {
  const selected = [...new Set(ids.flatMap(id => selectionUnit(id, objects)))]
  return movingObjects(selected, objects).filter(object => object.frame && canEnterFrame(object) &&
    !members(object.id, objects).some(item => item.locked)).map(object => setFrame(object, undefined, objects))
}

export function selectFrameChildren(id: string, objects: Objects) {
  if (objects.get(id)?.kind !== 'frame') return []
  return [...objects.values()].filter(object => object.kind !== 'thread' &&
    ancestors(object, objects).some(parent => parent.id === id)).map(object => object.id)
}

export function duplicateSelection(ids: string[], objects: Objects, distance = 28, increment = false) {
  const selected = new Set(ids)
  const single = ids.length === 1 && distance !== 0 ? objects.get(ids[0]!) : undefined
  const sweep = single?.kind === 'ellipse' && single.pie ? single.pie.end - single.pie.start : 0
  if (single?.pie && Math.abs(sweep) > 0 && Math.abs(sweep) < 2 * Math.PI) {
    const period = 2 * Math.PI
    let start = ((single.pie.end % period) + period) % period
    if (start + sweep > period) start -= period
    const item: CanvasObject = { ...single, id: requestId(), pie: { start, end: start + sweep },
      text: increment ? incrementLabel(single.text) : single.text, group: undefined, groups: undefined }
    return { objects: [item], selection: [item.id] }
  }
  const originals = Array.from(objects.values()).filter(object => object.kind !== 'thread' &&
    (selected.has(object.id) || ancestors(object, objects).some(parent => parent.kind === 'frame' && selected.has(parent.id))))
  const include = new Set(originals.map(object => object.id))
  const withinFrame = (id: string) => {
    const object = objects.get(id)
    return object && ancestors(object, objects).some(parent => parent.kind === 'frame' && selected.has(parent.id))
  }
  for (const object of objects.values()) {
    if (!include.has(object.id) && object.from && object.to && withinFrame(object.from) && withinFrame(object.to)) {
      originals.push(object)
    }
  }
  const clones = new Map(originals.map(object => [object.id, requestId()]))
  const remapGroups = remapGroupPaths(originals)
  const items = originals.map(object => {
    const parent = containerId(object)
    const offset = parent && clones.has(parent) ? 0 : distance
    return { ...object, id: clones.get(object.id)!, cover: undefined, created_at: object.kind === 'note' ? Date.now() : undefined, text: increment ? incrementLabel(object.text) : object.text, x: object.x + offset, y: object.y + offset,
      frame: object.frame && (clones.get(object.frame) ?? object.frame),
      anchor: object.anchor && (clones.get(object.anchor) ?? object.anchor),
      from: object.from && (clones.get(object.from) ?? object.from),
      to: object.to && (clones.get(object.to) ?? object.to),
      ...remapGroups(object), link: object.link?.startsWith('#') && clones.has(object.link.slice(1)) ? '#' + clones.get(object.link.slice(1)) : object.link }
  })
  return { objects: items, selection: ids.flatMap(id => clones.get(id) ?? []) }
}

export function removesLastPlacement(ids: string[], objects: Objects) {
  const removed = new Set(ids)
  const remaining = [...objects.values()].filter(item => !removed.has(item.id))
  const reviews = new Set(remaining.map(item => item.review))
  const canvases = new Set(remaining.map(item => item.board))
  return ids.some(id => {
    const item = objects.get(id)
    return (item?.review && !reviews.has(item.review)) || (item?.board && !canvases.has(item.board))
  })
}

export function deletionChanges(ids: string[], objects: Objects) {
  const items = Array.from(objects.values())
  const removable = ids.filter(id => objects.get(id) && !objects.get(id)?.locked && objects.get(id)?.kind !== 'thread')
  const remove = dependentIds(items.filter(object => object.kind !== 'thread'), removable)
  const removed = new Set(remove)
  const put = items.flatMap<CanvasObject>(object => {
    if (removed.has(object.id)) return []
    if (object.kind === 'thread' && object.anchor && removed.has(object.anchor)) {
      const { x, y } = worldBounds(object, objects)
      return [{ ...object, anchor: undefined, x, y }]
    }
    if (object.kind !== 'arrow') return []
    const from = object.from && !removed.has(object.from) ? object.from : undefined
    const to = object.to && !removed.has(object.to) ? object.to : undefined
    if (from === object.from && to === object.to) return []
    const world = worldBounds(object, objects)
    const points = lineVertices(object, world, objects)
    const bounds = boundsOfPoints(points)
    return [{ ...object, ...bounds, x: bounds.x - (world.x - object.x), y: bounds.y - (world.y - object.y),
      angle: undefined, flip_x: undefined, flip_y: undefined, bend: lineBend(object) || undefined, from, to,
      from_port: from ? object.from_port : undefined, to_port: to ? object.to_port : undefined,
      points: points.map(point => [point.x - bounds.x, point.y - bounds.y] as [number, number]) }]
  })
  return { put, remove }
}

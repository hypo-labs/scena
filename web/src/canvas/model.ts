import { validRole } from '../access/hosted-api'
import type { Role } from '../access/hosted-api'
import { isRecord } from '../preview/preview-protocol'

export type Point = { x: number, y: number }
export type Bounds = Point & { w: number, h: number }
export type Camera = Point & { zoom: number }

export const kinds = ['artifact', 'canvas', 'image', 'frame', 'note', 'text', 'draw', 'rect', 'ellipse', 'diamond', 'line', 'arrow', 'connection', 'thread'] as const
export type Kind = typeof kinds[number]
export type Message = { agent?: boolean, deleted?: boolean, id?: string, name: string, text: string }
export type CanvasObject = Bounds & {
  id: string
  kind: Kind
  review?: string
  board?: string
  cover?: true
  image?: string
  text?: string
  points?: [number, number][]
  color?: string
  filled?: boolean
  dashed?: boolean
  stroke?: number
  font_size?: number
  from?: string
  to?: string
  anchor?: string
  frame?: string
  group?: string
  revision?: string
  messages?: Message[]
  resolved?: boolean
}
export type Presence = {
  session: string
  name?: string
  agent?: boolean
  x?: number
  y?: number
  selection?: string[]
  camera?: Camera
  agent_label?: string
  listening?: boolean
  can_receive?: boolean
  busy?: boolean
  activity?: string
}
export type Board = {
  id: string
  title: string
  version: number
  role: Role
  context_key: string
  screenshots: string[]
  manage_access?: boolean
  local_author?: boolean
  cover_locked?: boolean
  discussion_access?: Record<string, { thread: boolean, messages: number[] }>
  objects: CanvasObject[]
  presence: Presence[]
}
export type Change = { id: string, before?: CanvasObject, after?: CanvasObject, threadIntent?: 'append' | 'resolve' | 'move' }

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function validCamera(value: unknown): value is Camera {
  return isRecord(value) && finite(value.x) && finite(value.y) && finite(value.zoom) && value.zoom > 0
}

function pair(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(finite)
}

function message(value: unknown): value is Message {
  return isRecord(value) && typeof value.name === 'string' && typeof value.text === 'string' && (value.agent === undefined || typeof value.agent === 'boolean') && (value.deleted === undefined || typeof value.deleted === 'boolean') &&
    (value.id === undefined || typeof value.id === 'string')
}

export function validBoardId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value)
}

function validObject(value: unknown): value is CanvasObject {
  return isRecord(value) && typeof value.id === 'string' && kinds.some(kind => kind === value.kind) &&
    finite(value.x) && finite(value.y) && finite(value.w) && finite(value.h) && value.w >= 0 && value.h >= 0 &&
    [value.review, value.text, value.color, value.from, value.to, value.anchor, value.frame, value.group, value.revision]
      .every(item => item === undefined || typeof item === 'string') &&
    (value.kind === 'image' ? typeof value.image === 'string' && /^[0-9a-f]{64}$/.test(value.image) : value.image === undefined) &&
    (value.kind === 'canvas' ? validBoardId(value.board) : value.board === undefined) &&
    (value.cover === undefined || value.kind === 'artifact' && value.cover === true) &&
    (value.filled === undefined || typeof value.filled === 'boolean') &&
    (value.dashed === undefined || typeof value.dashed === 'boolean') &&
    (value.stroke === undefined || finite(value.stroke)) && (value.font_size === undefined || finite(value.font_size)) &&
    (value.points === undefined || Array.isArray(value.points) && value.points.every(pair)) &&
    (value.messages === undefined || Array.isArray(value.messages) && value.messages.every(message)) &&
    (value.resolved === undefined || typeof value.resolved === 'boolean')
}

export function validPresence(value: unknown): value is Presence {
  return isRecord(value) && typeof value.session === 'string' &&
    (value.name === undefined || typeof value.name === 'string') &&
    (value.agent === undefined || typeof value.agent === 'boolean') &&
    (value.x === undefined || finite(value.x)) && (value.y === undefined || finite(value.y)) &&
    (value.selection === undefined || Array.isArray(value.selection) && value.selection.every(id => typeof id === 'string')) &&
    (value.camera === undefined || validCamera(value.camera)) &&
    (value.busy === undefined || typeof value.busy === 'boolean') &&
    (value.activity === undefined || typeof value.activity === 'string')
}

export function validBoard(value: unknown): value is Board {
  return isRecord(value) && typeof value.id === 'string' && typeof value.title === 'string' &&
    (value.cover_locked === undefined || typeof value.cover_locked === 'boolean') &&
    typeof value.context_key === 'string' && Array.isArray(value.screenshots) &&
    finite(value.version) && validRole(value.role) && (value.local_author === undefined || typeof value.local_author === 'boolean') && (value.manage_access === undefined || typeof value.manage_access === 'boolean') && Array.isArray(value.objects) && value.objects.every(validObject) &&
    Array.isArray(value.presence) && value.presence.every(validPresence)
}

export function applyChanges(objects: CanvasObject[], changes: Change[]) {
  const next = new Map(objects.map(object => [object.id, object]))
  for (const change of changes) {
    if (change.after) next.set(change.id, change.after)
    else next.delete(change.id)
  }
  return Array.from(next.values())
}

function comparable(object: CanvasObject) {
  return Object.entries(object).filter(([, value]) => value !== undefined).sort(([a], [b]) => a.localeCompare(b))
}

export function sameObject(a?: CanvasObject, b?: CanvasObject) {
  if (a === b) return true
  if (!a || !b) return false
  return JSON.stringify(comparable(a)) === JSON.stringify(comparable(b))
}

function sameMessage(a: Message | undefined, b: Message) {
  return b.id ? a?.id === b.id : !a?.id && a?.name === b.name && a.text === b.text
}

// Merge independent edits to the same thread against the latest saved object.
export function rebaseThread(change: Change, objects: ReadonlyMap<string, CanvasObject>): Change | undefined {
  const { before, after, threadIntent } = change
  const current = objects.get(change.id)
  if (!before || !after || current?.kind !== 'thread' || !threadIntent) return
  if (threadIntent === 'resolve') return { ...change, before: current, after: { ...current, resolved: after.resolved } }
  if (threadIntent === 'move') {
    const first = before.messages?.[0]
    if (current.anchor !== before.anchor || current.revision !== before.revision ||
      !first || !sameMessage(current.messages?.[0], first)) return
    if (current.x === after.x && current.y === after.y) return { ...change, before: current, after: current }
    if (current.x !== before.x || current.y !== before.y) return
    const parent = current.anchor ? objects.get(current.anchor) : undefined
    if (parent && (after.x < 0 || after.y < 0 || after.x > parent.w || after.y > parent.h)) return
    return { ...change, before: current, after: { ...current, x: after.x, y: after.y } }
  }
  const existing = current.messages ?? []
  const earlier = before.messages ?? []
  const appended = (after.messages ?? []).slice(earlier.length)
  let prefix = 0
  let boundary = 0
  while (boundary < existing.length && prefix < earlier.length) {
    if (sameMessage(existing[boundary], earlier[prefix]!)) prefix++
    boundary++
  }
  if (prefix !== earlier.length) return
  const remaining = existing.slice(boundary)
  const saved = appended.length > 0 && remaining.some((_, start) =>
    appended.every((message, offset) => sameMessage(remaining[start + offset], message)))
  return { ...change, before: current,
    after: saved ? current : { ...current, messages: [...existing, ...appended] } }
}

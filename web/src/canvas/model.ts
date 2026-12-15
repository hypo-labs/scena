import { validRole } from '../access/hosted-api'
import type { Role } from '../access/hosted-api'
import { isRecord } from '../preview/preview-protocol'

export type Point = { x: number, y: number }
export type Bounds = Point & { w: number, h: number }
export type Camera = Point & { zoom: number }

export const kinds = ['artifact', 'note', 'text', 'draw', 'rect', 'ellipse', 'arrow', 'connection', 'thread'] as const
export type Kind = typeof kinds[number]
export type Message = { name: string, text: string }
export type CanvasObject = Bounds & {
  id: string
  kind: Kind
  review?: string
  text?: string
  points?: [number, number][]
  color?: string
  from?: string
  to?: string
  anchor?: string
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
  objects: CanvasObject[]
  presence: Presence[]
}
export type Change = { id: string, before?: CanvasObject, after?: CanvasObject }

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function validCamera(value: unknown): value is Camera {
  return isRecord(value) && finite(value.x) && finite(value.y) && finite(value.zoom) && value.zoom > 0
}

function pair(value: unknown): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every(finite)
}

function message(value: unknown): value is Message {
  return isRecord(value) && typeof value.name === 'string' && typeof value.text === 'string'
}

function validObject(value: unknown): value is CanvasObject {
  return isRecord(value) && typeof value.id === 'string' && kinds.some(kind => kind === value.kind) &&
    finite(value.x) && finite(value.y) && finite(value.w) && finite(value.h) && value.w >= 0 && value.h >= 0 &&
    [value.review, value.text, value.color, value.from, value.to, value.anchor, value.revision]
      .every(item => item === undefined || typeof item === 'string') &&
    (value.points === undefined || Array.isArray(value.points) && value.points.every(pair)) &&
    (value.messages === undefined || Array.isArray(value.messages) && value.messages.every(message)) &&
    (value.resolved === undefined || typeof value.resolved === 'boolean')
}

function validPresence(value: unknown): value is Presence {
  return isRecord(value) && typeof value.session === 'string' &&
    (value.name === undefined || typeof value.name === 'string') &&
    (value.agent === undefined || typeof value.agent === 'boolean') &&
    (value.x === undefined || finite(value.x)) && (value.y === undefined || finite(value.y)) &&
    (value.selection === undefined || Array.isArray(value.selection) && value.selection.every(id => typeof id === 'string')) &&
    (value.camera === undefined || validCamera(value.camera)) &&
    (value.activity === undefined || typeof value.activity === 'string')
}

export function validBoard(value: unknown): value is Board {
  return isRecord(value) && typeof value.id === 'string' && typeof value.title === 'string' &&
    typeof value.context_key === 'string' && Array.isArray(value.screenshots) &&
    finite(value.version) && validRole(value.role) && (value.manage_access === undefined || typeof value.manage_access === 'boolean') && Array.isArray(value.objects) && value.objects.every(validObject) &&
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

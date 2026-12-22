import { validRole } from '../access/roles'
import type { Role } from '../access/hosted-api'
import { isRecord } from '../preview/preview-protocol'

export const MAX_BOARD_OBJECTS = 4096
export const MAX_BOARD_CONTENT_BYTES = 16 * 1024 * 1024

export type Point = { x: number, y: number }
export type Bounds = Point & { w: number, h: number }
export type Camera = Point & { zoom: number }

export const kinds = ['artifact', 'canvas', 'image', 'embed', 'frame', 'note', 'text', 'draw', 'rect', 'ellipse', 'diamond', 'line', 'arrow', 'connection', 'thread'] as const
export type Kind = typeof kinds[number]
export type Message = { agent?: boolean, deleted?: boolean, id?: string, name: string, text: string }
export const arrowheads = ['none', 'arrow', 'bar', 'circle', 'circle_outline', 'triangle', 'triangle_outline',
  'diamond', 'diamond_outline', 'cardinality_one', 'cardinality_many', 'cardinality_one_or_many',
  'cardinality_exactly_one', 'cardinality_zero_or_one', 'cardinality_zero_or_many'] as const
export type Arrowhead = typeof arrowheads[number]
export type ObjectStyle = {
  background?: string
  text_color?: string
  fill?: 'solid' | 'hachure' | 'cross-hatch' | 'zigzag'
  stroke_style?: 'solid' | 'dashed' | 'dotted'
  roughness?: 0 | 1 | 2
  seed?: number
  rounded?: boolean
  opacity?: number
  font_name?: string
  font?: 'hand' | 'sans' | 'mono' | 'serif'
  align?: 'left' | 'center' | 'right'
  vertical_align?: 'top' | 'middle' | 'bottom'
  auto_resize?: boolean
  pressure?: 'constant' | 'variable'
  route?: 'straight' | 'curved' | 'elbow'
  start_head?: Arrowhead
  end_head?: Arrowhead
  label_position?: number
}
export type CanvasObject = Bounds & {
  id: string
  kind: Kind
  review?: string
  board?: string
  cover?: true
  image?: string
  text?: string
  created_at?: number
  points?: [number, number][]
  fixed_segments?: number[]
  bend?: number
  color?: string
  filled?: boolean
  dashed?: boolean
  stroke?: number
  font_size?: number
  slide_order?: number
  slide_skip?: boolean
  slide_template?: boolean
  slide_no_download?: boolean
  reveal_step?: number
  from?: string
  to?: string
  from_port?: [number, number]
  to_port?: [number, number]
  anchor?: string
  frame?: string
  group?: string
  groups?: string[]
  revision?: string
  messages?: Message[]
  resolved?: boolean
  style?: ObjectStyle
  angle?: number
  flip_x?: boolean
  flip_y?: boolean
  locked?: boolean
  closed?: boolean
  layer?: number
  pressures?: number[]
  crop?: Bounds
  pie?: { start: number, end: number }
  link?: string
}
export type Laser = { id: string, points: [number, number, number][] }
export type SlidePlayback = { frame: string, step: number, pair_key?: string, pair_id?: string, admission?: boolean, admitted?: string[], spotlight?: boolean }
export type SlideCommand = { id: string, target: string, pair_key?: string, action: 'next' | 'back' | 'restart' }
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
  laser?: Laser
  presentation?: SlidePlayback
  controller?: SlideCommand
  presentation_request?: string
  hand_raised?: boolean
  reaction?: { id: string, kind: "applause" | "hand" | "like" }
}
export type Board = {
  id: string
  title: string
  organization_id?: string
  version: number
  role: Role
  context_key: string
  background?: string
  screenshots: string[]
  manage_access?: boolean
  local_author?: boolean
  cover_locked?: boolean
  discussion_access?: Record<string, { thread: boolean, messages: number[] }>
  objects: CanvasObject[]
  presence: Presence[]
}
export type Change = { id: string, before?: CanvasObject, after?: CanvasObject, threadIntent?: 'append' | 'resolve' | 'move' }
export type BoardEdit = { changes: Change[], background?: { before: string, after: string } }

export function validBackground(value: unknown): value is string {
  return typeof value === 'string' && (value === '' || /^#[a-f\d]{6}$/i.test(value))
}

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

function optionalEnum(value: unknown, values: readonly unknown[]) {
  return value === undefined || values.includes(value)
}

function range(value: unknown, min: number, max: number) {
  return finite(value) && value >= min && value <= max
}

function integer(value: unknown, min: number, max: number) {
  return range(value, min, max) && Number.isInteger(value)
}

function validLink(value: unknown, kind: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) return false
  if (kind !== 'embed' && /^#[a-zA-Z0-9_-]{1,128}$/.test(value)) return true
  try {
    const url = new URL(value)
    return ['http:', 'https:'].includes(url.protocol) && !!url.hostname && !url.username && !url.password
  } catch { return false }
}

function validStyle(value: unknown, kind: unknown) {
  if (!isRecord(value)) return false
  const edge = ['line', 'arrow', 'connection'].includes(String(kind))
  return Object.keys(value).every(key => [
    'background', 'text_color', 'fill', 'stroke_style', 'roughness', 'seed', 'rounded', 'opacity', 'font', 'align', 'vertical_align',
    'font_name', 'auto_resize', 'pressure', 'route', 'start_head', 'end_head', 'label_position',
  ].includes(key)) &&
    [value.background, value.text_color].every(color => color === undefined || typeof color === 'string' && /^(transparent|#(?:[a-f0-9]{3}|[a-f0-9]{4}|[a-f0-9]{6}|[a-f0-9]{8}))$/i.test(color)) &&
    optionalEnum(value.fill, ['solid', 'hachure', 'cross-hatch', 'zigzag']) &&
    optionalEnum(value.stroke_style, ['solid', 'dashed', 'dotted']) &&
    optionalEnum(value.roughness, [0, 1, 2]) &&
    (value.seed === undefined || integer(value.seed, 0, 0xffffffff)) &&
    (value.font_name === undefined || typeof value.font_name === 'string' && value.font_name.trim().length > 0 &&
      Array.from(value.font_name).length <= 80 && /^[\p{L}\p{N} ._-]+$/u.test(value.font_name)) &&
    [value.rounded, value.auto_resize].every(item => item === undefined || typeof item === 'boolean') &&
    (value.opacity === undefined || range(value.opacity, 0, 100)) &&
    optionalEnum(value.font, ['hand', 'sans', 'mono', 'serif']) &&
    optionalEnum(value.align, ['left', 'center', 'right']) &&
    optionalEnum(value.vertical_align, ['top', 'middle', 'bottom']) &&
    (value.pressure === undefined || kind === 'draw' && optionalEnum(value.pressure, ['constant', 'variable'])) &&
    (edge || [value.route, value.start_head, value.end_head, value.label_position].every(item => item === undefined)) &&
    optionalEnum(value.route, ['straight', 'curved', 'elbow']) &&
    optionalEnum(value.start_head, arrowheads) && optionalEnum(value.end_head, arrowheads) &&
    (value.label_position === undefined || range(value.label_position, 0, 1))
}

function validCrop(value: unknown): value is Bounds {
  if (!isRecord(value)) return false
  const { x, y, w, h } = value
  return Object.keys(value).length === 4 && finite(x) && finite(y) && finite(w) && finite(h) &&
    x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1 && y + h <= 1
}

function validAppearance(value: Record<string, unknown>) {
  const transformable = !['thread', 'frame', 'artifact', 'canvas'].includes(String(value.kind))
  return (value.style === undefined || validStyle(value.style, value.kind)) &&
    (value.created_at === undefined || value.kind === 'note' && integer(value.created_at, 0, Number.MAX_SAFE_INTEGER)) &&
    (value.angle === undefined || transformable && range(value.angle, -Math.PI * 2, Math.PI * 2)) &&
    (transformable || value.flip_x === undefined && value.flip_y === undefined) &&
    [value.flip_x, value.flip_y, value.locked, value.closed].every(item => item === undefined || typeof item === 'boolean') &&
    (value.groups === undefined || Array.isArray(value.groups) && value.groups.length > 0 && value.groups.length <= 32 &&
      value.kind !== 'thread' && value.kind !== 'frame' && value.groups.at(-1) === value.group &&
      value.groups.every(group => typeof group === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(group) && group !== value.id) &&
      new Set(value.groups).size === value.groups.length) &&
    (value.from_port === undefined || typeof value.from === 'string' && pair(value.from_port) && value.from_port.every(item => range(item, 0, 1))) &&
    (value.to_port === undefined || typeof value.to === 'string' && pair(value.to_port) && value.to_port.every(item => range(item, 0, 1))) &&
    (value.layer === undefined || integer(value.layer, -0x80000000, 0x7fffffff)) &&
    (value.closed === undefined || value.kind === 'line' || value.kind === 'draw') &&
    (value.bend === undefined || ['arrow', 'connection'].includes(String(value.kind)) && finite(value.bend)) &&
    (value.fixed_segments === undefined || ['line', 'arrow', 'connection'].includes(String(value.kind)) &&
      Array.isArray(value.fixed_segments) && value.fixed_segments.length > 0 && Array.isArray(value.points) &&
      value.fixed_segments.every((index: unknown) => integer(index, 1, (value.points as unknown[]).length - 3)) &&
      new Set(value.fixed_segments).size === value.fixed_segments.length) &&
    (value.pressures === undefined || value.kind === 'draw' && Array.isArray(value.points) && Array.isArray(value.pressures) &&
      value.points.length === value.pressures.length && value.pressures.every(item => range(item, 0, 1))) &&
    (value.crop === undefined || value.kind === 'image' && validCrop(value.crop)) &&
    (value.pie === undefined || value.kind === 'ellipse' && isRecord(value.pie) && Object.keys(value.pie).length === 2 &&
      range(value.pie.start, -Math.PI * 2, Math.PI * 2) && range(value.pie.end, -Math.PI * 2, Math.PI * 2)) &&
    (value.link === undefined ? value.kind !== 'embed' : validLink(value.link, value.kind))
}

export function validObject(value: unknown): value is CanvasObject {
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
    (value.slide_order === undefined || value.kind === 'frame' && Number.isInteger(value.slide_order) && Number(value.slide_order) >= 0 && Number(value.slide_order) <= 512) &&
    (value.slide_skip === undefined || value.kind === 'frame' && typeof value.slide_skip === 'boolean') &&
    (value.slide_template === undefined || value.kind === 'frame' && typeof value.slide_template === 'boolean') &&
    (value.slide_no_download === undefined || value.kind === 'frame' && typeof value.slide_no_download === 'boolean') &&
    (value.reveal_step === undefined || !['frame', 'thread'].includes(String(value.kind)) && Number.isInteger(value.reveal_step) && Number(value.reveal_step) > 0 && Number(value.reveal_step) <= 512) &&
    (value.points === undefined || Array.isArray(value.points) && value.points.every(pair)) &&
    (value.messages === undefined || Array.isArray(value.messages) && value.messages.every(message)) &&
    (value.resolved === undefined || typeof value.resolved === 'boolean') && validAppearance(value)
}

export function validPresence(value: unknown): value is Presence {
  return isRecord(value) && typeof value.session === 'string' &&
    (value.name === undefined || typeof value.name === 'string') &&
    (value.agent === undefined || typeof value.agent === 'boolean') &&
    (value.x === undefined || finite(value.x)) && (value.y === undefined || finite(value.y)) &&
    (value.selection === undefined || Array.isArray(value.selection) && value.selection.every(id => typeof id === 'string')) &&
    (value.camera === undefined || validCamera(value.camera)) &&
    (value.laser === undefined || isRecord(value.laser) && typeof value.laser.id === 'string' &&
      Array.isArray(value.laser.points) && value.laser.points.length <= 128 &&
      value.laser.points.every(point => Array.isArray(point) && point.length === 3 && point.every(finite))) &&
    (value.presentation === undefined || isRecord(value.presentation) && typeof value.presentation.frame === 'string' &&
      (value.presentation.admission === undefined || typeof value.presentation.admission === 'boolean') &&
      (value.presentation.admitted === undefined || Array.isArray(value.presentation.admitted) && value.presentation.admitted.length <= 64 &&
        value.presentation.admitted.every(id => typeof id === 'string')) &&
      (value.presentation.spotlight === undefined || typeof value.presentation.spotlight === 'boolean') &&
      (value.presentation.pair_id === undefined || typeof value.presentation.pair_id === 'string') &&
      Number.isInteger(value.presentation.step) && Number(value.presentation.step) >= 0 && Number(value.presentation.step) <= 512) &&
    (value.presentation_request === undefined || typeof value.presentation_request === 'string') &&
    (value.hand_raised === undefined || typeof value.hand_raised === 'boolean') &&
    (value.controller === undefined || isRecord(value.controller) && typeof value.controller.id === 'string' &&
      typeof value.controller.target === 'string' && ['next', 'back', 'restart'].includes(String(value.controller.action))) &&
    (value.reaction === undefined || isRecord(value.reaction) && typeof value.reaction.id === 'string' &&
      ['applause', 'hand', 'like'].includes(String(value.reaction.kind))) &&
    (value.busy === undefined || typeof value.busy === 'boolean') &&
    (value.activity === undefined || typeof value.activity === 'string')
}

export function validBoard(value: unknown): value is Board {
  return isRecord(value) && typeof value.id === 'string' && typeof value.title === 'string' &&
    (value.cover_locked === undefined || typeof value.cover_locked === 'boolean') &&
    typeof value.context_key === 'string' && Array.isArray(value.screenshots) &&
    (value.background === undefined || validBackground(value.background)) && finite(value.version) && validRole(value.role) && (value.local_author === undefined || typeof value.local_author === 'boolean') && (value.manage_access === undefined || typeof value.manage_access === 'boolean') && Array.isArray(value.objects) && value.objects.length <= MAX_BOARD_OBJECTS && value.objects.every(validObject) &&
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

function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(comparable)
  if (!isRecord(value)) return value
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, comparable(item)]))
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

// Canvas-wide preview state outlives individual cards, including those hidden by presentation mode.
export function retainPreviewState<T>(previous: Record<string, T>, objects: ReadonlyMap<string, CanvasObject>) {
  let next = previous
  for (const id of Object.keys(previous)) {
    const object = objects.get(id)
    if (object?.kind === 'artifact' || object?.kind === 'image') continue
    if (next === previous) next = { ...previous }
    delete next[id]
  }
  return next
}

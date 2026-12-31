import { customIdentity, instanceName } from '../instance'
import { requestId } from '../request-id'
import { validObject, validBackground, MAX_BOARD_OBJECTS, MAX_BOARD_CONTENT_BYTES } from './model'
import type { Arrowhead, CanvasObject, ObjectStyle, Point } from './model'
import { bendAt, bendMiddle, fixedPort, layerOrder, lineBend, lineVertices, worldBounds } from './geometry'
import { imageData } from './drawing-data'
import { portableLink } from './portable-link'
import { pngDrawing, svgDrawing } from './drawing-metadata'

// The interchange format is independent of Scena's authorization and review graph.
// Never accept review IDs, board IDs, thread data or other private Scena references
// from a drawing file. All imported IDs are generated for the destination board.
type RecordValue = Record<string, unknown>
type DrawingStyle = ObjectStyle
type DrawingObject = CanvasObject
export type DrawingFile = { type: 'excalidraw', version: 2, source: string, elements: RecordValue[], appState: RecordValue, files: Record<string, RecordValue> }
export type DrawingAsset = { dataURL: string, mimeType: string }
export type DrawingLibrary = { id: string, name: string, elements: RecordValue[], files?: Record<string, RecordValue> }
export type ImportedDrawing = { objects: CanvasObject[], skipped: number, background?: string }
const drawingSource = customIdentity ? instanceName : 'https://scena.hypolabs.co'
const maxObjects = MAX_BOARD_OBJECTS
const maxCoordinate = 10_000_000
const maxFileSize = 96 * 1024 * 1024
const tau = Math.PI * 2
const heads: Arrowhead[] = ['none', 'arrow', 'bar', 'circle', 'circle_outline', 'triangle', 'triangle_outline', 'diamond', 'diamond_outline', 'cardinality_one', 'cardinality_many', 'cardinality_one_or_many', 'cardinality_exactly_one', 'cardinality_zero_or_one', 'cardinality_zero_or_many']
const kindMap: Record<string, DrawingObject['kind']> = {
  rectangle: 'rect', ellipse: 'ellipse', diamond: 'diamond', line: 'line', arrow: 'arrow',
  freedraw: 'draw', text: 'text', frame: 'frame', magicframe: 'frame', image: 'image',
  stickyNote: 'note', stickynote: 'note', embeddable: 'embed',
}

function record(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined
}
function records(values: unknown[]): RecordValue[] {
  return values.flatMap(value => {
    const item = record(value)
    return item ? [item] : []
  })
}
function number(value: unknown, fallback: number, min = -maxCoordinate, max = maxCoordinate) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback
}
function string(value: unknown) { return typeof value === 'string' ? value : undefined }
function choice<T extends string>(value: unknown, values: readonly T[]): T | undefined {
  return values.find(item => item === value)
}
function text(value: unknown, maximum = 16_384) {
  const content = string(value)?.replaceAll('\0', '')
  if (content === undefined) return
  if (new TextEncoder().encode(content).length > maximum) throw Error(`An element contains more text than ${instanceName} can preserve.`)
  return content
}
function color(value: unknown) {
  const c = string(value)
  return c && /^(?:#[\da-f]{3}|#[\da-f]{4}|#[\da-f]{6}|#[\da-f]{8}|transparent)$/i.test(c) ? c : undefined
}
function arrowhead(value: unknown): Arrowhead | undefined {
  if (value === null) return 'none'
  if (value === 'dot') return 'circle'
  if (value === 'crowfoot_one') return 'cardinality_one'
  if (value === 'crowfoot_many') return 'cardinality_many'
  if (value === 'crowfoot_one_or_many') return 'cardinality_one_or_many'
  return choice(value, heads)
}
function points(value: unknown): [number, number][] | undefined {
  if (!Array.isArray(value)) return
  const valid = value.filter((point): point is [number, number] => Array.isArray(point) && point.length === 2 && point.every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= maxCoordinate))
  if (valid.length !== value.length) throw Error('The drawing has invalid path coordinates.')
  if (valid.length > 2048) throw Error('An imported path exceeds the supported point limit (2,048).')
  return valid
}
function font(value: unknown): DrawingStyle['font'] {
  if (value === 3) return 'mono'
  if (value === 1 || value === 5 || value === 8) return 'hand'
  return 'sans'
}
function safeLink(value: unknown, ids: Map<string, string>) {
  const link = string(value)
  if (!link || link.length > 2048) return
  if (link.startsWith('#')) {
    const id = ids.get(link.slice(1))
    return id ? '#' + id : undefined
  }
  try {
    const parsed = new URL(link)
    if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password) return portableLink(parsed.href)
  } catch { /* Invalid link. */ }
}
function drawingStyle(source: RecordValue, label?: RecordValue): DrawingStyle {
  const foreground = label ?? source
  const type = source.type
  const linear = type === 'line' || type === 'arrow'
  return {
    background: color(source.backgroundColor ?? source.bgColor),
    text_color: color(label?.strokeColor ?? label?.color),
    fill: choice(source.fillStyle, ['solid', 'hachure', 'cross-hatch', 'zigzag']),
    stroke_style: choice(source.strokeStyle, ['solid', 'dashed', 'dotted']),
    roughness: source.roughness === undefined ? undefined : Math.round(number(source.roughness, 0, 0, 2)) as 0 | 1 | 2,
    seed: source.seed === undefined ? undefined : Math.round(number(source.seed, 1, 0, 0xffffffff)),
    rounded: source.roundness !== undefined ? source.roundness !== null : undefined,
    opacity: source.opacity === undefined ? undefined : number(source.opacity, 100, 0, 100),
    font: foreground.fontFamily === undefined ? undefined : font(foreground.fontFamily),
    font_name: (() => { const name = string(record(record(foreground.customData)?.scena)?.fontName ?? (typeof foreground.fontFamily === 'string' ? foreground.fontFamily.replace(/^[a-z]+:/i, '') : undefined)); return name && /^[\p{L}\p{N} ._-]{1,80}$/u.test(name) ? name : undefined })(),
    align: choice(foreground.textAlign, ['left', 'center', 'right']),
    vertical_align: choice(foreground.verticalAlign, ['top', 'middle', 'bottom']),
    auto_resize: typeof source.autoResize === 'boolean' ? source.autoResize : undefined,
    pressure: type === 'freedraw' && source.simulatePressure === false ? 'variable' : undefined,
    route: linear ? source.elbowed === true ? 'elbow' : source.roundness ? 'curved' : 'straight' : undefined,
    start_head: linear ? arrowhead(source.startArrowhead) : undefined,
    end_head: linear ? arrowhead(source.endArrowhead) : undefined,
    label_position: linear && typeof foreground.labelPosition === 'number' ? number(foreground.labelPosition, .5, 0, 1) : undefined,
  }
}

export function parseDrawing(raw: unknown): { elements: RecordValue[], files: RecordValue, background?: string } {
  const source = record(raw)
  if (!source || !Array.isArray(source.elements)) throw Error('Choose a valid Excalidraw drawing.')
  if (source.elements.length > 10_000) throw Error('This drawing has too many elements.')
  return { elements: records(source.elements), files: record(source.files) ?? {}, background: (() => { const value = record(source.appState)?.viewBackgroundColor; return validBackground(value) ? value : undefined })() }
}

export type StagedDrawing = ImportedDrawing & { assets: Map<string, DrawingAsset> }

export function validateDrawing(items: CanvasObject[], existing: CanvasObject[] = []) {
  const objects = [...existing, ...items]
  if (objects.length > MAX_BOARD_OBJECTS) throw Error(`This canvas would contain ${objects.length} objects. The limit is ${MAX_BOARD_OBJECTS}.`)
  if (new TextEncoder().encode(JSON.stringify(objects)).length > MAX_BOARD_CONTENT_BYTES) throw Error('This drawing exceeds the canvas content limit.')
  const parents = new Map<string, string | undefined>()
  for (const object of items) {
    if (!validObject(object) || [object.x, object.y, object.w, object.h, ...(object.points?.flat() ?? [])].some(value => Math.abs(value) > maxCoordinate)) throw Error('The drawing has an invalid or oversized element.')
    const groups = object.groups ?? (object.group ? [object.group] : [])
    groups.forEach((group, index) => {
      const parent = groups[index + 1]
      if (parents.has(group) && parents.get(group) !== parent) throw Error('The drawing contains inconsistent nested groups.')
      parents.set(group, parent)
    })
  }
}

export function stageDrawing(raw: unknown, at: Point): StagedDrawing {
  const { elements, files, background } = parseDrawing(raw)
  const active = elements.filter(element => element.isDeleted !== true)
  const sources = new Map<string, RecordValue>()
  const labels = new Map<string, RecordValue>()
  for (const element of active) {
    const id = string(element.id)
    if (id) sources.set(id, element)
    const container = string(element.containerId)
    if (element.type === 'text' && container) labels.set(container, element)
  }
  const candidates = active.filter(element => {
    const container = string(element.containerId)
    const parent = container && sources.get(container)
    return !(element.type === 'text' && parent && ['rectangle', 'ellipse', 'diamond', 'arrow', 'stickyNote', 'stickynote'].includes(String(parent.type)))
  })
  if (candidates.length > maxObjects) throw Error(`The drawing exceeds the canvas object limit (${maxObjects}).`)
  const ids = new Map<string, string>()
  for (const element of candidates) {
    const id = string(element.id)
    if (id) {
      if (ids.has(id)) throw Error('The drawing contains duplicate element IDs.')
      ids.set(id, requestId())
    }
  }
  const groups = new Map<string, string>()
  const fileDigests = new Map<string, string>()
  const assets = new Map<string, DrawingAsset>()
  const output: DrawingObject[] = []
  let skipped = 0
  for (const [index, source] of candidates.entries()) {
    const kind = Object.hasOwn(kindMap, String(source.type)) ? kindMap[String(source.type)] : undefined
    if (!kind) { skipped++; continue }
    const originalId = string(source.id)
    const id = originalId && ids.get(originalId) || requestId()
    const label = (originalId && labels.get(originalId)) || record(source.label)
    const groupIds = Array.isArray(source.groupIds) ? source.groupIds : [source.groupId]
    const originalGroup = [...groupIds].reverse().find((value: unknown) => typeof value === 'string') as string | undefined
    const groupPath = groupIds.filter((value): value is string => typeof value === 'string')
    for (const group of groupPath) if (!groups.has(group)) groups.set(group, requestId())
    const link = safeLink(source.link, ids)
    if (kind === 'embed' && (!link || link.startsWith('#'))) { skipped++; continue }
    const style = drawingStyle(source, label)
    if (kind === 'frame' || kind === 'embed') {
      // These have their own visual chrome. Shape style is not applied to it.
      for (const field of Object.keys(style) as (keyof DrawingStyle)[]) delete style[field]
    }
    const labelText = text(label?.originalText ?? label?.text)
    const labelSize = label?.fontSize ?? source.fontSize
    const object: DrawingObject = {
      id, kind, created_at: kind === 'note' && typeof source.created === 'number' ? Math.round(number(source.created, Date.now(), 0, Number.MAX_SAFE_INTEGER)) : undefined, x: number(source.x ?? source.startX, 0), y: number(source.y ?? source.startY, 0),
      w: number(source.width, 120, 0, maxCoordinate), h: number(source.height, 80, 0, maxCoordinate),
      text: kind === 'frame' ? text(source.name, 640)?.replace(/[\x00-\x1f\x7f]/g, ' ') : labelText ?? text(source.originalText ?? source.text),
      color: color(source.strokeColor ?? source.color), filled: Boolean(style.background && style.background !== 'transparent'),
      dashed: style.stroke_style === 'dashed', stroke: number(source.strokeWidth, 2, .5, 12),
      font_size: labelSize === undefined ? undefined : Math.round(number(labelSize, 18, 8, 128)),
      style, angle: number(source.angle, 0, -tau, tau), locked: source.locked === true || undefined,
      group: kind !== 'frame' && originalGroup ? groups.get(originalGroup) : undefined,
      groups: kind !== 'frame' && groupPath.length ? groupPath.map(group => groups.get(group)!) : undefined, layer: index,
      link,
    }
    if (kind === 'frame') { object.w = Math.max(1, object.w); object.h = Math.max(1, object.h); object.angle = undefined }
    if (kind === 'text' && source.width === undefined) {
      object.w = Math.max(24, (object.text ?? '').split('\n').reduce((n, line) => Math.max(n, line.length), 0) * (object.font_size ?? 18) * .6)
      object.h = Math.max(24, (object.text ?? '').split('\n').length * (object.font_size ?? 18) * 1.3)
    }
    if (kind === 'arrow' || kind === 'line' || kind === 'draw') {
      let path = points(source.points)
      if (!path?.length && kind !== 'draw') path = [[0, 0], [number(source.endX, object.x + object.w) - object.x, number(source.endY, object.y + object.h) - object.y]]
      if (!path?.length) { skipped++; continue }
      const x = Math.min(...path.map(p => p[0])), y = Math.min(...path.map(p => p[1]))
      object.x += x; object.y += y
      object.w = Math.max(...path.map(p => p[0])) - x
      object.h = Math.max(...path.map(p => p[1])) - y
      object.points = path.map(([px, py]) => [px - x, py - y])
      if (kind === 'line') object.closed = source.polygon === true || undefined
      if (kind === 'arrow') {
        const from = string(record(source.startBinding)?.elementId ?? record(source.start)?.id)
        const to = string(record(source.endBinding)?.elementId ?? record(source.end)?.id)
        object.from = from && ids.get(from) || undefined
        object.to = to && ids.get(to) || undefined
        const fixed = (value: unknown): [number, number] | undefined => Array.isArray(value) && value.length === 2 ? [number(value[0], .5, 0, 1), number(value[1], .5, 0, 1)] : undefined
        const metadata = record(record(source.customData)?.scena)
        if (object.from && metadata?.dynamicStart !== true) object.from_port = fixed(record(source.startBinding)?.fixedPoint)
        const [tail, middle, tip] = object.points
        if (metadata?.bent === true && object.points.length === 3 && tail && middle && tip) {
          const at = ([x, y]: [number, number]) => ({ x, y })
          object.bend = bendAt(at(tail), at(tip), at(middle)) || undefined
          object.points = [tail, tip]
        }
        if (object.to && metadata?.dynamicEnd !== true) object.to_port = fixed(record(source.endBinding)?.fixedPoint)
      }
      if (kind !== 'draw') {
        const metadata = record(record(source.customData)?.scena)
        const stored = Array.isArray(metadata?.fixedSegments) ? metadata.fixedSegments :
          Array.isArray(source.fixedSegments) ? source.fixedSegments.map(segment => {
            const index = record(segment)?.index
            return typeof index === 'number' ? index - 1 : undefined
          }) : []
        const fixed = [...new Set(stored.filter((index): index is number =>
          typeof index === 'number' && Number.isInteger(index) && index > 0 && index < path!.length - 2))]
        object.fixed_segments = fixed.length ? fixed : undefined
      }
      if (kind === 'draw' && Array.isArray(source.pressures) && source.pressures.length === path.length) {
        object.pressures = source.pressures.map(value => number(value, .5, 0, 1))
      }
    }
    if (kind === 'ellipse') {
      const arc = record(source.arc)
      if (arc) {
        const start = number(arc.start, 0, 0, tau)
        const sweep = number(arc.sweep, tau, 0, tau)
        if (sweep > 0 && sweep < tau) object.pie = start + sweep <= tau ? { start, end: start + sweep } : { start: start - tau, end: start + sweep - tau }
      }
    }
    if (kind === 'image') {
      const fileId = string(source.fileId)
      const file = fileId && record(files[fileId])
      const dataURL = file && string(file.dataURL)
      const mimeType = file && string(file.mimeType)
      if (!fileId || !dataURL || !mimeType) { skipped++; continue }
      if (!fileDigests.has(fileId)) {
        const digest = requestId().replaceAll('-', '').padEnd(64, '0')
        fileDigests.set(fileId, digest)
        assets.set(digest, { dataURL, mimeType })
      }
      object.image = fileDigests.get(fileId)
      object.text = text(record(record(source.customData)?.scena)?.mermaidSource) ?? object.text
      const scale = source.scale
      if (Array.isArray(scale)) { object.flip_x = Number(scale[0]) < 0 || undefined; object.flip_y = Number(scale[1]) < 0 || undefined }
      const crop = record(source.crop)
      if (crop) {
        const w = number(crop.naturalWidth, 0, 0), h = number(crop.naturalHeight, 0, 0)
        if (w > 0 && h > 0) {
          const x = number(crop.x, 0, 0, w - 1) / w, y = number(crop.y, 0, 0, h - 1) / h
          object.crop = { x, y, w: number(crop.width, w, 1, w * (1 - x)) / w, h: number(crop.height, h, 1, h * (1 - y)) / h }
        }
      }
    }
    const frame = string(source.frameId)
    if (kind !== 'frame' && !object.from && !object.to && frame) object.frame = ids.get(frame)
    output.push(object)
  }
  const byId = new Map(output.map(object => [object.id, object]))
  const groupCounts = new Map<string, number>()
  for (const object of output) if (object.group) groupCounts.set(object.group, (groupCounts.get(object.group) ?? 0) + 1)
  if (!output.length) return { objects: [], skipped, background, assets }
  const left = Math.min(...output.map(item => item.x)), top = Math.min(...output.map(item => item.y))
  const right = Math.max(...output.map(item => item.x + item.w)), bottom = Math.max(...output.map(item => item.y + item.h))
  const dx = at.x - (left + right) / 2, dy = at.y - (top + bottom) / 2
  for (const object of output) {
    const frame = object.frame && byId.get(object.frame)
    if (frame && frame.kind !== 'frame') object.frame = undefined
    if (object.group && groupCounts.get(object.group) === 1) { object.group = undefined; object.groups = undefined }
    const bindKinds = ['rect', 'ellipse', 'diamond', 'text', 'note', 'image', 'embed', 'draw']
    if (object.from && !bindKinds.includes(byId.get(object.from)?.kind ?? '')) { object.from = undefined; object.from_port = undefined }
    if (object.to && !bindKinds.includes(byId.get(object.to)?.kind ?? '')) { object.to = undefined; object.to_port = undefined }
    if (object.from && object.to === object.from) { object.to = undefined; object.to_port = undefined }
    if (object.link?.startsWith('#') && !byId.has(object.link.slice(1))) object.link = undefined
  }
  // Frame coordinates in Scena are local; exports use global coordinates.
  const frames = new Map(output.filter(object => object.kind === 'frame').map(frame => [frame.id, { x: frame.x, y: frame.y }]))
  for (const object of output) {
    const parent = object.frame && frames.get(object.frame)
    if (!parent) object.frame = undefined
    object.x += parent ? -parent.x : dx
    object.y += parent ? -parent.y : dy
    // Omit unset nested properties for stable conflict comparisons.
    if (object.style && Object.values(object.style).every(value => value === undefined)) delete object.style
  }
  validateDrawing(output)
  let assetBytes = 0
  for (const image of assets.values()) {
    assetBytes += imageData(image).size
    if (assetBytes > maxFileSize || assets.size > 1024) throw Error('The drawing exceeds the image payload limit.')
  }
  return { objects: output, skipped, background, assets }
}

export async function importDrawing(raw: unknown, at: Point, upload: (asset: DrawingAsset) => Promise<string>): Promise<ImportedDrawing> {
  const result = stageDrawing(raw, at)
  const digests = new Map<string, string>()
  for (const [id, asset] of result.assets) digests.set(id, await upload(asset))
  return { ...result, objects: result.objects.map(object => object.image ? { ...object, image: digests.get(object.image)! } : object) }
}

export async function readDrawingFile(file: File) {
  if (file.size > maxFileSize) throw Error('The drawing is larger than 96 MB.')
  if (file.type === 'image/png' || file.name.toLowerCase().endsWith('.png')) return pngDrawing(file)
  if (file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg')) return svgDrawing(await file.text())
  try { return JSON.parse(await file.text()) as unknown } catch { throw Error('Choose a valid Excalidraw JSON file.') }
}

export async function convertMermaid(definition: string, at: Point, elbow = true) {
  if (!definition.trim()) throw Error('Enter a Mermaid diagram.')
  const { parseMermaidToExcalidraw } = await import('@excalidraw/mermaid-to-excalidraw')
  const result = await parseMermaidToExcalidraw(definition, { elbow, maxEdges: 500, maxTextSize: 50_000 })
  const staged = stageDrawing(result, at)
  for (const item of staged.objects) if (item.kind === 'image') item.text = text(definition)
  validateDrawing(staged.objects)
  return staged
}

function exportFont(value: DrawingStyle['font']) {
  return value === 'hand' ? 5 : value === 'mono' ? 3 : 2
}
function exportHead(value: Arrowhead | undefined) { return value === 'none' ? null : value ?? null }

export async function exportDrawing(objects: CanvasObject[], assets: (digest: string) => Promise<DrawingAsset>, background = '#ffffff', universe?: Map<string, CanvasObject>): Promise<DrawingFile> {
  const files: DrawingFile['files'] = {}
  const elements: RecordValue[] = []
  const byId = universe ?? new Map(objects.map(object => [object.id, object]))
  const supported = new Set(['rect', 'ellipse', 'diamond', 'line', 'arrow', 'connection', 'draw', 'text', 'note', 'frame', 'image', 'embed'])
  const included = new Set(objects.filter(object => supported.has(object.kind)).map(object => object.id))
  for (const object of [...objects].sort(layerOrder)) {
    if (!supported.has(object.kind)) continue
    const { x, y, w, h } = worldBounds(object, byId)
    const style = object.style ?? {}
    const linear = ['arrow', 'connection', 'line'].includes(object.kind)
    const type = object.kind === 'rect' ? 'rectangle' : object.kind === 'draw' ? 'freedraw' : object.kind === 'note' ? 'stickynote' : object.kind === 'connection' ? 'arrow' : object.kind === 'embed' ? 'embeddable' : object.kind
    const base: RecordValue = {
      id: object.id, type, x, y, width: w, height: h, angle: object.angle ?? 0,
      strokeColor: object.color ?? '#593628', backgroundColor: style.background ?? (object.filled ? object.color ?? '#593628' : object.kind === 'note' ? '#ffcf4a' : 'transparent'),
      fillStyle: style.fill ?? 'solid', strokeWidth: object.stroke ?? 2.5, strokeStyle: style.stroke_style ?? (object.dashed ? 'dashed' : 'solid'),
      roughness: style.roughness ?? 0, opacity: style.opacity ?? 100,
      groupIds: object.groups ?? (object.group ? [object.group] : []), frameId: object.frame && included.has(object.frame) ? object.frame : null,
      roundness: style.rounded || style.route === 'curved' ? { type: 3 } : null,
      seed: style.seed ?? 1, version: 1, versionNonce: 1, index: null, isDeleted: false, updated: Date.now(), created: object.created_at ?? null, customData: style.font_name ? { scena: { fontName: style.font_name } } : undefined,
      boundElements: [], link: portableLink(object.link) ?? null, locked: object.locked ?? false,
    }
    if (linear) {
      const vertices = lineVertices(object, { x, y, w, h }, byId)
      const bend = lineBend(object)
      if (bend) vertices.splice(1, 0, bendMiddle(vertices[0]!, vertices[1]!, bend))
      const start = vertices[0]!
      const from = object.from && included.has(object.from) ? byId.get(object.from) : undefined
      const to = object.to && included.has(object.to) ? byId.get(object.to) : undefined
      Object.assign(base, {
      customData: { scena: { fontName: style.font_name, dynamicStart: !!from && !object.from_port, dynamicEnd: !!to && !object.to_port, fixedSegments: object.fixed_segments, bent: bend ? true : undefined } },
      x: start.x, y: start.y, angle: 0,
      width: Math.max(...vertices.map(p => p.x)) - Math.min(...vertices.map(p => p.x)),
      height: Math.max(...vertices.map(p => p.y)) - Math.min(...vertices.map(p => p.y)),
      points: vertices.map(point => [point.x - start.x, point.y - start.y]), polygon: object.closed ?? false,
      startBinding: from ? { elementId: from.id, fixedPoint: object.from_port ?? fixedPort(from, start, byId), mode: 'orbit', focus: 0, gap: 4 } : null,
      endBinding: to ? { elementId: to.id, fixedPoint: object.to_port ?? fixedPort(to, vertices.at(-1)!, byId), mode: 'orbit', focus: 0, gap: 4 } : null,
      startArrowhead: exportHead(style.start_head), endArrowhead: exportHead(style.end_head ?? (type === 'arrow' ? 'arrow' : 'none')), elbowed: style.route === 'elbow',
      fixedSegments: style.route === 'elbow' ? object.fixed_segments?.map(index => ({
        index: index + 1, start: [vertices[index]!.x - start.x, vertices[index]!.y - start.y],
        end: [vertices[index + 1]!.x - start.x, vertices[index + 1]!.y - start.y],
      })) ?? null : null,
      })
    }
    if (type === 'ellipse') {
      base.arc = null
      if (object.pie) {
        const sweep = object.pie.end - object.pie.start
        const start = sweep < 0 ? object.pie.end : object.pie.start
        base.arc = { start: ((start % tau) + tau) % tau, sweep: Math.min(tau, Math.abs(sweep)) || tau }
      }
    }
    if (type === 'freedraw') Object.assign(base, { points: object.points ?? [], pressures: object.pressures ?? [], simulatePressure: style.pressure !== 'variable' })
    if (type === 'frame') base.name = object.text ?? 'Frame'
    if (type === 'stickynote') base.baseHeight = h
    if (type === 'image' && object.image) {
      const digest = object.image
      if (!files[digest]) files[digest] = { ...await assets(digest), id: digest, created: Date.now() }
      if (object.text) base.customData = { scena: { mermaidSource: object.text } }
      Object.assign(base, { fileId: digest, status: 'saved', scale: [object.flip_x ? -1 : 1, object.flip_y ? -1 : 1], crop: null })
      if (object.crop) {
        const data = files[digest]!
        const url = String(data.dataURL)
        const content = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), char => char.charCodeAt(0))
        const bitmap = await createImageBitmap(new Blob([content], { type: String(data.mimeType) }))
        const { width, height } = bitmap
        bitmap.close()
        base.crop = { x: object.crop.x * width, y: object.crop.y * height, width: object.crop.w * width, height: object.crop.h * height, naturalWidth: width, naturalHeight: height }
      }
    }
    const textFields = { text: object.text ?? '', originalText: object.text ?? '', fontSize: object.font_size ?? 18,
      fontFamily: exportFont(style.font), textAlign: style.align ?? (object.kind === 'text' ? 'left' : 'center'),
      verticalAlign: style.vertical_align ?? 'middle', lineHeight: 1.25, autoResize: style.auto_resize ?? true }
    if (type === 'text') Object.assign(base, textFields, { containerId: null, strokeColor: style.text_color ?? base.strokeColor })
    elements.push(base)
    if (type !== 'text' && type !== 'frame' && type !== 'image' && object.text) {
      const labelId = requestId()
      const labelH = textFields.fontSize * 1.25 * object.text.split('\n').length
      const labelW = Math.min(w, Math.max(1, ...object.text.split('\n').map(line => line.length)) * textFields.fontSize * .6)
      elements.push({ ...base, ...textFields, id: labelId, type: 'text', x: x + (w - labelW) / 2, y: y + (h - labelH) / 2,
        width: labelW, height: labelH, strokeColor: style.text_color ?? object.color ?? '#593628', containerId: object.id, backgroundColor: 'transparent', boundElements: [], labelPosition: style.label_position ?? .5 })
      base.boundElements = [{ id: labelId, type: 'text' }]
    }
  }
  const indexed = new Map(elements.map(element => [element.id, element]))
  for (const object of objects) {
    if (object.kind !== 'arrow' && object.kind !== 'connection') continue
    for (const endpoint of [object.from, object.to]) {
      const target = indexed.get(endpoint)
      if (target && Array.isArray(target.boundElements)) target.boundElements.push({ id: object.id, type: 'arrow' })
    }
  }
  return { type: 'excalidraw', version: 2, source: drawingSource, elements, appState: { viewBackgroundColor: background, gridSize: null }, files }
}

export function readLibrary(raw: unknown): DrawingLibrary[] {
  const input = record(raw)
  const items = input?.libraryItems ?? input?.library
  if (input?.type !== 'excalidrawlib' || !Array.isArray(items)) throw Error('Choose an Excalidraw library file.')
  return items.flatMap((item, index) => {
    const entry = record(item)
    const elements = Array.isArray(item) ? item : entry?.elements
    if (!Array.isArray(elements) || !elements.length || elements.length > maxObjects) return []
    const objects = records(elements)
    const label = objects.find(element => element.type === 'text' && typeof element.text === 'string')?.text
    const fallback = typeof label === 'string' && label.trim() ? label.split('\n')[0]!.slice(0, 32) : `Item ${index + 1}`
    return { id: requestId(), name: text(entry?.name, 128) ?? fallback, elements: objects, files: record(entry?.files ?? input.files) as DrawingLibrary['files'] }
  })
}

export function writeLibrary(items: DrawingLibrary[]) {
  return { type: 'excalidrawlib', version: 2, source: drawingSource, libraryItems: items.map(item => ({ ...item, status: 'published', created: Date.now() })) }
}

type Context = { before: string, after: string }
type Evidence = Context & {
  label: string
  quote: string
  truncated: boolean
  incomplete?: true
}
type Locator = { tag: string, path: number[] }
type RangeTarget = Evidence & Locator & { kind: 'range', context?: Context }
export type Target =
  | (Evidence & { anchor: string })
  | (Evidence & Locator & { kind: 'element', structure?: string })
  | RangeTarget

export type RevealBoundary = [left: number, right: number, top: number]
export type Box = [left: number, top: number, width: number, height: number]
export type PreviewSelection = { id: number, boxes: Box[], input: 'pointer' | 'touch' }
export type DraftCapture = { id: string, kind: 'comment' | 'replacement' }
export type AttachmentStatus = 'attached' | 'removed' | 'hidden' | 'ambiguous'
export type TargetGeometry = { status: AttachmentStatus, box: Box | null, outline?: Box[] }
export type GeometryTarget = { target: Target, sameRevision: boolean }
export type GeometryMeasurement = GeometryTarget & { outline?: boolean }
export const geometryBatchSize = 4
export type PreviewCommand =
  | { type: 'mode', inspect: boolean, text: boolean, capture: DraftCapture | null, request: string }
  | { type: 'capture-selection', id: number, request: string }
  | { type: 'selection-focus', id: number, focused: boolean }
  | ({ type: 'observe', request: string } & GeometryTarget)
  | ({ type: 'reveal', request: string, boundaries: RevealBoundary[], scrollOnly: boolean } & GeometryTarget)
  | { type: 'measure', targets: GeometryMeasurement[], request: string }
  | { type: 'hold-recovery', active: boolean }
  | { type: 'presentation-active', active: boolean }

export type SubmissionResult =
  | { status: 'queued', submissionId: string }
  | { status: 'cancelled' | 'busy' | 'unavailable' | 'invalid' | 'unknown' }
export type SubmissionProposal = {
  form: unknown
  respond: (result: SubmissionResult) => void
  finalFocus: () => HTMLIFrameElement | false
}

type PreviewMessage = { generation: string, document: string } & (
  | { type: 'ready' | 'browse' | 'restore-controls' | 'escape' | 'geometry-dirty' }
  | { type: 'blocked', resource: string }
  | { type: 'submit', request: number, form: unknown }
  | { type: 'navigate', destination: string }
  | ({ type: 'highlight', hint: string } & ({ box: Box | null, animate?: true } | { boxes: Box[] }))
  | { type: 'draft-outline', request: string, boxes: Box[] }
  | { type: 'selection', selection: PreviewSelection | null }
  | { type: 'selection-captured', request: string, target: RangeTarget | null }
  | { type: 'pick', target: Target }
  | { type: 'mode-applied', request: string }
  | { type: 'attachment', request: string, status: AttachmentStatus }
  | { type: 'observation', request: string, status: AttachmentStatus | 'unavailable' }
  | { type: 'geometry', request: string, results: TargetGeometry[] }
)

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function bounded(value: unknown, limit: number): value is string {
  return typeof value === 'string' && Array.from(value).length <= limit
}

export function validTarget(target: unknown): target is Target {
  if (!isRecord(target) ||
      !bounded(target.label, 256) || !bounded(target.quote, 2000) ||
      !bounded(target.before, 256) || !bounded(target.after, 256) ||
      typeof target.truncated !== 'boolean' ||
      ('incomplete' in target && target.incomplete !== true)) return false
  let fields = Object.keys(target).length - ('incomplete' in target ? 1 : 0)
  if ('anchor' in target) return fields === 6 && bounded(target.anchor, 256) && !!target.anchor
  if ('structure' in target) {
    if (target.kind !== 'element' || !target.incomplete ||
        typeof target.structure !== 'string' || !/^[0-9a-f]{16}$/.test(target.structure)) return false
    fields--
  }
  if ('context' in target) {
    const context = target.context
    if (target.kind !== 'range' || !isRecord(context) || Object.keys(context).length !== 2 ||
        !bounded(context.before, 256) || !bounded(context.after, 256) ||
        !(context.before || context.after)) return false
    fields--
  }
  return fields === 8 && (target.kind === 'element' || target.kind === 'range') &&
    typeof target.tag === 'string' && /^[a-zA-Z][a-zA-Z0-9-]{0,63}$/.test(target.tag) &&
    Array.isArray(target.path) && target.path.length > 0 && target.path.length <= 32 &&
    target.path.every((part: unknown) => typeof part === 'number' && Number.isInteger(part) &&
      part > 0 && part <= 65535)
}

function validPreviewTarget(target: unknown): target is Target {
  return validTarget(target) && (!('kind' in target) || target.kind !== 'range' || !!target.quote.trim())
}

function validRangeTarget(target: unknown): target is RangeTarget {
  return validPreviewTarget(target) && 'kind' in target && target.kind === 'range'
}

function validBox(box: unknown): box is Box {
  if (!Array.isArray(box) || box.length !== 4) return false
  const [left, top, width, height]: unknown[] = box
  return typeof left === 'number' && Math.abs(left) <= 1e8 &&
    typeof top === 'number' && Math.abs(top) <= 1e8 &&
    typeof width === 'number' && width >= 0 && width <= 1e8 &&
    typeof height === 'number' && height >= 0 && height <= 1e8
}

function validAttachment(status: unknown): status is AttachmentStatus {
  return status === 'attached' || status === 'removed' || status === 'hidden' || status === 'ambiguous'
}

function validVisibleBox(value: unknown): value is Box {
  return validBox(value) && value[0] >= 0 && value[1] >= 0 && value[2] > 0 && value[3] > 0
}

function validGeometry(value: unknown): value is TargetGeometry {
  if (!isRecord(value) || !validAttachment(value.status)) return false
  const outlined = 'outline' in value
  if (Object.keys(value).length !== (outlined ? 3 : 2) || (outlined &&
      ((value.status !== 'attached' && value.status !== 'ambiguous') || !Array.isArray(value.outline) || !value.outline.length ||
        value.outline.length > 64 || !value.outline.every(validVisibleBox)))) return false
  return value.box === null ||
    ((value.status === 'attached' || value.status === 'ambiguous') && validVisibleBox(value.box))
}

function validMessage(msg: unknown, generation: string, documentId: string, size: number): msg is PreviewMessage {
  if (!isRecord(msg) || msg.generation !== generation || msg.document !== documentId) return false
  const fields = Object.keys(msg).length
  switch (msg.type) {
    case 'ready':
    case 'browse':
    case 'restore-controls':
    case 'escape':
    case 'geometry-dirty':
      return fields === 3 && size <= 200
    case 'submit':
      return fields === 5 && 'form' in msg && typeof msg.request === 'number' && Number.isSafeInteger(msg.request) && msg.request > 0
    case 'navigate':
      return fields === 4 && typeof msg.destination === 'string' && /^(?:id:)?[a-zA-Z0-9_-]{1,128}$/.test(msg.destination)
    case 'blocked':
      return fields === 4 && bounded(msg.resource, 180) && !!msg.resource
    case 'highlight':
      if (!bounded(msg.hint, 48)) return false
      if ('animate' in msg) {
        return fields === 6 && msg.animate === true && !!msg.hint && !('boxes' in msg) && validBox(msg.box)
      }
      return fields === 5 && ('box' in msg ? msg.box === null || validBox(msg.box) :
        Array.isArray(msg.boxes) && msg.boxes.length <= 64 && msg.boxes.every(validBox))
    case 'selection':
      return fields === 4 && (msg.selection === null || (isRecord(msg.selection) &&
        Object.keys(msg.selection).length === 3 && typeof msg.selection.id === 'number' &&
        Number.isSafeInteger(msg.selection.id) && msg.selection.id > 0 &&
        (msg.selection.input === 'pointer' || msg.selection.input === 'touch') &&
        Array.isArray(msg.selection.boxes) && msg.selection.boxes.length <= 64 &&
        msg.selection.boxes.every(validVisibleBox)))
    case 'selection-captured':
      return fields === 5 && typeof msg.request === 'string' && /^[a-f0-9-]{36}$/.test(msg.request) &&
        (msg.target === null || validRangeTarget(msg.target))
    case 'draft-outline':
      return fields === 5 && typeof msg.request === 'string' && /^[a-f0-9-]{36}$/.test(msg.request) &&
        Array.isArray(msg.boxes) && msg.boxes.length <= 64 && msg.boxes.every(validVisibleBox)
    case 'pick':
      return fields === 4 && validPreviewTarget(msg.target)
    case 'attachment':
    case 'observation':
      return fields === 5 && bounded(msg.request, 64) &&
        (validAttachment(msg.status) || (msg.type === 'observation' && msg.status === 'unavailable'))
    case 'geometry':
      return fields === 5 && typeof msg.request === 'string' && /^[a-f0-9-]{36}$/.test(msg.request) &&
        Array.isArray(msg.results) && msg.results.length > 0 && msg.results.length <= geometryBatchSize &&
        msg.results.every(validGeometry)
    case 'mode-applied':
      return fields === 4 && typeof msg.request === 'string' && /^[a-f0-9-]{36}$/.test(msg.request)
    default:
      return false
  }
}

export function previewMessage(event: MessageEvent<unknown>, frame: Window | null,
                               generation: string, documentId: string | null): PreviewMessage | null {
  if (!frame || !documentId || event.source !== frame || event.origin !== 'null' ||
      typeof event.data !== 'string' || event.data.length > 32768) return null
  try {
    const msg: unknown = JSON.parse(event.data)
    return validMessage(msg, generation, documentId, event.data.length) ? msg : null
  } catch {
    return null
  }
}

export function observationQuery(data: unknown, version: number, revision: string) {
  if (typeof data !== 'string' || data.length > 512) return null
  try {
    const query: unknown = JSON.parse(data)
    if (!isRecord(query) || query.version !== version || query.revision !== revision ||
        typeof query.thread !== 'string' || typeof query.request !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(query.request)) return null
    return { request: query.request, thread: query.thread }
  } catch {
    return null
  }
}

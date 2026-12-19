import { getStroke } from 'perfect-freehand'
import { MessageCircle } from 'lucide-react'
import { cloneElement, memo, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type SVGProps } from 'react'
import { clippedBounds, clippingFrame, line, lineEnds, worldBounds } from './geometry'
import type { Bounds, CanvasObject, Presence } from './model'
import { zoomStyle } from './zoom-style'

const defaultColor = 'var(--margin-action)'

function markColor(color?: string) {
  return color && /^(?:#[\da-f]{3,8}|[a-z]+)$/i.test(color) ? color : defaultColor
}

function Freehand({ object, x, y }: { object: CanvasObject, x: number, y: number }) {
  // Bake the initial placement into the path. Only moved strokes need a
  // transform, and dragging a frame never recomputes its stroke outlines.
  const [origin] = useState({ x, y })
  const data = useMemo(() => {
    const points = (object.points ?? []).map(([px, py]) => [px + origin.x, py + origin.y])
    const outline = getStroke(points, { size: 2 * (object.stroke ?? 2.5), thinning: 0.55, smoothing: 0.6, streamline: 0.5, last: true })
    return outline.length ? 'M' + outline.map(point => point.join(',')).join(' L') + ' Z' : ''
  }, [object.points, object.stroke, origin])
  const transform = x === origin.x && y === origin.y ? undefined : `translate(${x - origin.x} ${y - origin.y})`
  return <path transform={transform} stroke="#fff" strokeOpacity=".8" strokeWidth={2} strokeLinejoin="round"
    paintOrder="stroke" fill={markColor(object.color)} d={data} />
}

// Keep the ink legible on dark HTML without changing the shared mark color.
function outlined(shape: ReactElement<SVGProps<SVGElement>>, object: CanvasObject) {
  const color = markColor(object.color)
  const width = object.stroke ?? 2.5
  const strokeDasharray = object.dashed ? '9 6' : undefined
  return <>
    {cloneElement(shape, { stroke: '#fff', strokeWidth: width + 2, strokeDasharray, fill: 'none', strokeOpacity: .8, pointerEvents: 'none' })}
    {cloneElement(shape, { stroke: color, strokeWidth: width, strokeDasharray,
      ...(object.filled && !line(object) ? { fill: color, fillOpacity: .24 } : {}) })}
  </>
}

function Mark({ object, x, y, edges }: {
  object: CanvasObject, x: number, y: number, edges?: ReturnType<typeof lineEnds>
}) {
  const { w, h } = object
  if (edges) {
    const [start, end] = edges
    if (object.kind === 'line') {
      const d = `M${start.x} ${start.y} L${end.x} ${end.y}`
      return <g strokeLinecap="round"><path className="canvas-line-hit" d={d} />{outlined(<path d={d} />, object)}</g>
    }
    const dx = end.x - start.x
    const dy = end.y - start.y
    const length = Math.hypot(dx, dy)
    const ux = length ? dx / length : 0
    const uy = length ? dy / length : 0
    const cap = Math.min(13, length / 3)
    const tail = { x: end.x - ux * cap, y: end.y - uy * cap }
    return <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path className="canvas-line-hit" d={`M${start.x} ${start.y} L${end.x} ${end.y}`} />
      {outlined(<path
        d={`M${start.x} ${start.y} L${end.x} ${end.y} M${tail.x + uy * cap * .5} ${tail.y - ux * cap * .5} L${end.x} ${end.y} L${tail.x - uy * cap * .5} ${tail.y + ux * cap * .5}`} />, object)}
    </g>
  }
  if (object.kind === 'draw') return <Freehand object={object} x={x} y={y} />
  if (object.kind === 'diamond') return outlined(<polygon fill="transparent"
    points={`${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`} />, object)
  if (object.kind === 'rect') return outlined(<rect x={x} y={y} width={w} height={h} rx={4} fill="transparent" />, object)
  return outlined(<ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} fill="transparent" />, object)
}

function markProps(object: CanvasObject, byId: Map<string, CanvasObject>) {
  const bounds = worldBounds(object, byId)
  return { object, x: bounds.x, y: bounds.y, edges: line(object) ? lineEnds(object, bounds, byId) : undefined }
}

// Pass resolved geometry so moving a parent updates its children without
// invalidating every unrelated mark when the draft map changes.
const SavedMark = memo(function SavedMark({ clipPath, stale, ...props }: ReturnType<typeof markProps> & {
  clipPath?: string, stale: boolean
}) {
  const { object } = props
  const label = shapeLabel(object) && object.text
  const title = [label, stale && 'Created on an earlier artifact revision'].filter(Boolean).join('\n')
  return <g role="graphics-symbol" aria-label={label ? `${object.kind}, ${label}` : object.kind}
    data-object={object.id} data-kind={object.kind} clipPath={clipPath}>
    {title && <title>{title}</title>}
    <Mark {...props} />
  </g>
})

type LayerProps = {
  objects: CanvasObject[]
  byId: Map<string, CanvasObject>
  moving: ReadonlyMap<string, CanvasObject>
  staleRevision: (object: CanvasObject) => boolean
}

const SavedMarks = memo(function SavedMarks({ objects, byId, moving, staleRevision }: LayerProps) {
  const clipId = useId()
  const marks = objects.filter(object => line(object) || ['draw', 'rect', 'ellipse', 'diamond'].includes(object.kind))
  return <>
    <defs>{objects.filter(object => object.kind === 'frame').map(frame =>
      <clipPath key={frame.id} id={`${clipId}-${frame.id}`} clipPathUnits="userSpaceOnUse">
        <rect x={frame.x} y={frame.y} width={frame.w} height={frame.h} />
      </clipPath>)}</defs>
    {marks.map(object => {
      const frame = !moving.has(object.id) && clippingFrame(object, byId)
      return <SavedMark key={object.id} {...markProps(object, byId)} stale={staleRevision(object)}
        clipPath={frame ? `url(#${clipId}-${frame.id})` : undefined} />
    })}
  </>
})

export function MarkLayer({ draft, ...layer }: LayerProps & { draft?: CanvasObject }) {
  return <svg className="canvas-marks">
    <SavedMarks {...layer} />
    {draft && draft.kind !== 'frame' && <g className="canvas-draft"><Mark {...markProps(draft, layer.byId)} /></g>}
  </svg>
}

export function ResizeHandle() {
  return <span className="canvas-resize" data-resize aria-hidden="true" />
}

const shapeInsets: Partial<Record<CanvasObject['kind'], number>> = { rect: 1, ellipse: .7, diamond: .5 }

function contentHeight(element: HTMLTextAreaElement) {
  const previous = element.style.height
  element.style.height = '0px'
  const height = element.scrollHeight
  element.style.height = previous
  return height
}

// One editor for notes, text and shape labels. It reports the height its
// content needs so the object can grow while the person types.
function TextEditor({ label, initial, fit, onSave, onCancel, onHeight }: {
  label: string
  initial?: string
  fit?: boolean
  onSave: (text: string) => void
  onCancel: () => void
  onHeight?: (height: number) => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  function measure() {
    const element = field.current
    if (!element) return
    const height = contentHeight(element)
    if (fit) element.style.height = height + 'px'
    onHeight?.(height)
  }
  useLayoutEffect(measure, [])
  function save(element: HTMLTextAreaElement) {
    if (done.current) return
    done.current = true
    onSave(element.value)
  }
  return <textarea ref={field} data-ui aria-label={label} autoFocus maxLength={4000} spellCheck={false}
    defaultValue={initial} onInput={measure}
    onFocus={event => {
      const end = event.currentTarget.value.length
      event.currentTarget.setSelectionRange(end, end)
    }}
    onBlur={event => save(event.currentTarget)}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (event.shiftKey) { done.current = true; onCancel() } else save(event.currentTarget)
      }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        save(event.currentTarget)
      }
    }} />
}

export const TextCard = memo(function TextCard({ scale, object, x, y, selected, editor, staleRevision, canEdit, clipPath }: {
  scale?: number
  object: CanvasObject
  x: number
  y: number
  selected: boolean
  staleRevision: boolean
  canEdit: boolean
  clipPath?: string
  editor?: { onSave: (text: string) => void, onCancel: () => void, onHeight: (height: number) => void }
}) {
  const note = object.kind === 'note'
  return <article className={'canvas-object ' + (note ? 'canvas-note' : 'canvas-text')}
    data-kind={object.kind} data-object={object.id} data-selected={selected || undefined} data-editing={!!editor || undefined}
    style={{ ...scale && zoomStyle(scale), left: x, top: y, width: object.w, height: object.h, clipPath,
      ...object.font_size && { '--object-font-size': object.font_size + 'px' },
      color: !note && object.color ? markColor(object.color) : undefined,
      backgroundColor: note && object.color ? `color-mix(in srgb, ${object.color} 45%, #fff9e9)` : undefined }}>
    {editor ? <TextEditor label={note ? 'Edit sticky note' : 'Edit text'} initial={object.text}
      {...editor} /> :
      <div className="canvas-text-content" title={staleRevision ? 'Created on an earlier artifact revision' : canEdit ? 'Double-click to edit' : undefined}>{object.text || (note ? 'Sticky note' : 'Text')}</div>}
    {selected && canEdit && !editor && <ResizeHandle />}
  </article>
})

export function shapeLabel(object: CanvasObject) {
  return object.kind in shapeInsets
}

// The height a shape needs so its label fits inside the visible outline.
export function shapeHeight(object: CanvasObject, content: number) {
  return (content + 16) / (shapeInsets[object.kind] ?? 1)
}

// Older or manually resized shapes may have less room than their text needs.
// Fit their display font without changing the chosen font or persisted geometry.
function fitLabel(element: HTMLDivElement) {
  element.style.fontSize = ''
  element.style.removeProperty('--label-lines')
  element.style.removeProperty('--label-marker-size')
  delete element.dataset.overflow
  const fits = () => element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth
  if (fits()) return

  const chosen = parseFloat(getComputedStyle(element).fontSize)
  const minimum = Math.min(12, chosen)
  element.style.fontSize = minimum + 'px'
  if (fits()) {
    // A bounded search minimizes layout reads, even for a very large font.
    let low = minimum
    let high = chosen
    while (high - low > .5) {
      const middle = (low + high) / 2
      element.style.fontSize = middle + 'px'
      if (fits()) low = middle
      else high = middle
    }
    element.style.fontSize = low + 'px'
    return
  }

  const lineHeight = parseFloat(getComputedStyle(element).lineHeight)
  const lines = Math.floor(element.clientHeight / lineHeight)
  if (lines > 0 && element.clientWidth >= minimum) {
    element.style.setProperty('--label-lines', String(lines))
    element.dataset.overflow = 'clamped'
  } else {
    element.style.setProperty('--label-marker-size', Math.min(minimum, element.clientHeight, element.clientWidth) + 'px')
    element.style.fontSize = '0px'
    element.dataset.overflow = 'marker'
  }
}

function ShapeLabelText({ text, width, height, inset, fontSize }: {
  text: string, width: number, height: number, inset: number, fontSize?: number
}) {
  const field = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = field.current!
    fitLabel(element)
    let active = true
    if (document.fonts.status === 'loading') {
      void document.fonts.ready.then(() => { if (active) fitLabel(element) })
    }
    return () => { active = false }
  }, [text, width, height, inset, fontSize])
  return <div ref={field}>{text}</div>
}

export function ShapeLabel({ object, bounds, editing, clipPath, onSave, onCancel, onHeight }: {
  object: CanvasObject
  bounds: Bounds
  editing: boolean
  clipPath?: string
  onSave: (text: string) => void
  onCancel: () => void
  onHeight?: (height: number) => void
}) {
  if (!editing && !object.text) return null
  const inset = shapeInsets[object.kind] ?? 1
  const padding = inset < 1 ? `${bounds.h * (1 - inset) / 2}px ${bounds.w * (1 - inset) / 2}px` : undefined
  return <div className="canvas-shape-label" data-kind={object.kind} data-editing={editing || undefined}
    style={{ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, clipPath, padding,
      ...object.font_size && { '--object-font-size': object.font_size + 'px' },
      color: object.color ? markColor(object.color) : undefined }}>
    {editing ? <TextEditor fit label="Edit shape label" initial={object.text}
      onSave={onSave} onCancel={onCancel} onHeight={onHeight} /> :
      <ShapeLabelText text={object.text ?? ''} width={bounds.w} height={bounds.h} inset={inset} fontSize={object.font_size} />}
  </div>
}

export function ThreadPin({ scale, object, bounds, number, selected, movable, onOpen }: {
  scale: number
  object: CanvasObject, bounds: Bounds, number: number, selected: boolean, movable: boolean, onOpen: () => void
}) {
  return <button type="button" data-ui data-object={object.id} className="canvas-pin" data-movable={movable || undefined} data-resolved={object.resolved || undefined}
    style={{ ...zoomStyle(scale), left: bounds.x, top: bounds.y }} aria-label={`Thread ${number}${object.resolved ? ', resolved' : ''}`}
    aria-pressed={selected} title={object.messages?.[0]?.text} onClick={onOpen}>
    <MessageCircle size={14} />{number}
  </button>
}

const participantColors = ['#285da7', '#8d3982', '#1d7666', '#79442d', '#6d5320']
export function personColor(person: Presence) {
  return participantColors[Array.from(person.session).reduce((sum, char) => sum + char.charCodeAt(0), 0) % participantColors.length]!
}
export function personName(person: Presence) {
  if (person.agent && person.agent_label && person.name) return person.agent_label + ' · ' + person.name
  return person.name || (person.agent ? 'Agent ' + person.session.slice(0, 6) : 'Collaborator')
}

export function SelectionMarks({ scale, selected, collaborators, objects, canResize }: {
  scale: number
  selected: string[], collaborators: Presence[], objects: Map<string, CanvasObject>, canResize: boolean
}) {
  function outlines(ids: string[], person?: Presence) {
    return ids.flatMap(id => {
      const object = objects.get(id)
      if (!object || object.kind === 'thread' || !person && ['artifact', 'canvas', 'note', 'text', 'frame', 'image'].includes(object.kind)) return []
      const bounds = clippedBounds(object, objects)
      if (!bounds) return []
      const color = person && personColor(person)
      const style = { ...zoomStyle(scale), left: bounds.x - 3, top: bounds.y - 3, width: bounds.w + 6, height: bounds.h + 6,
        '--collaborator': color } as CSSProperties
      return [<div key={id} data-object={id} className={person ? 'canvas-remote-selection' : 'canvas-selection'} style={style}>
        {!person && canResize && ['rect', 'ellipse', 'diamond'].includes(object.kind) && <ResizeHandle />}
      </div>]
    })
  }
  return <>{collaborators.map(person => <div key={person.session}>{outlines(person.selection ?? [], person)}</div>)}
    {outlines(selected)}
  </>
}

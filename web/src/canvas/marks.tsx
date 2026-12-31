import { getStroke } from 'perfect-freehand'
import rough from 'roughjs'
import { MessageCircle } from 'lucide-react'
import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { boundsOfPoints, clippedBounds, clippingFrame, intersects, layerOrder, line, lineRoute, worldBounds } from './geometry'
import type { Arrowhead, Bounds, CanvasObject, Point, Presence } from './model'
import { zoomStyle } from './zoom-style'
import { useLayerMap, useObjectLayer } from './layers'
import { canRotate, transformBounds, transformRoots } from './transforms'

const defaultColor = 'var(--drawing-stroke)'

function markColor(color?: string) {
  return color && /^(?:#[\da-f]{3,8}|[a-z]+)$/i.test(color) ? color : defaultColor
}

export function objectTransform(object: CanvasObject) {
  const angle = object.angle ?? 0
  const x = object.flip_x ? -1 : 1
  const y = object.flip_y ? -1 : 1
  return angle || x === -1 || y === -1 ? `rotate(${angle}rad) scale(${x}, ${y})` : undefined
}

function svgTransform(object: CanvasObject) {
  const { w, h } = object
  const angle = (object.angle ?? 0) * 180 / Math.PI
  return `translate(${w / 2} ${h / 2}) rotate(${angle}) scale(${object.flip_x ? -1 : 1} ${object.flip_y ? -1 : 1}) translate(${-w / 2} ${-h / 2})`
}

function pathFrom(points: Point[], close = false) {
  return points.length ? 'M' + points.map(point => `${point.x} ${point.y}`).join(' L') + (close ? ' Z' : '') : ''
}

const generator = rough.generator()

function seed(object: CanvasObject) {
  // RoughJS reserves zero for unseeded randomness.
  return (object.style?.seed ?? [...object.id].reduce((hash, char) => Math.imul(31, hash) + char.charCodeAt(0), 7)) & 0x7fffffff || 1
}

function fillColor(object: CanvasObject) {
  return object.style?.background ?? (object.filled ? markColor(object.color) : 'none')
}

function dash(object: CanvasObject) {
  const style = object.style?.stroke_style ?? (object.dashed ? 'dashed' : 'solid')
  const width = object.stroke ?? 2.5
  return style === 'dashed' ? [width * 3.6, width * 2.4] : style === 'dotted' ? [width * .2, width * 2.4] : undefined
}

function StrokePath({ object, d, closed, native }: { object: CanvasObject, d: string, closed?: boolean, native?: boolean }) {
  const color = markColor(object.color)
  const width = object.stroke ?? 2.5
  const fill = closed ? fillColor(object) : 'none'
  const roughness = object.style?.roughness ?? 0
  const fillStyle = object.style?.fill ?? 'solid'
  const strokeDash = dash(object)
  const rendered = useMemo(() => {
    if (!roughness && fillStyle === 'solid') return
    return generator.toPaths(generator.path(d, {
      seed: seed(object), stroke: color, strokeWidth: width, fill, fillStyle,
      roughness, hachureGap: Math.max(4, width * 2.5), preserveVertices: true,
      disableMultiStroke: !roughness, disableMultiStrokeFill: !roughness,
      fixedDecimalPlaceDigits: 2,
    }))
  }, [object.id, object.style?.seed, d, color, width, fill, fillStyle, roughness])
  const fillOpacity = object.style?.background === undefined && object.filled ? .24 : 1
  if (native && !rendered) {
    const { w, h } = object
    const shape = (props: import('react').SVGAttributes<SVGElement>) =>
      object.kind === 'rect' ? <rect {...props} x={0} y={0} width={w} height={h} rx={object.style?.rounded === false ? 0 : Math.min(w / 2, h / 2, object.style?.rounded ? Math.min(w, h) * .14 : 4)} /> :
      object.kind === 'diamond' ? <polygon {...props} points={`${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`} /> :
      <ellipse {...props} cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} />
    return <g strokeLinejoin="round">
      {shape({ stroke: color === 'transparent' ? 'none' : '#fff', strokeWidth: width + 2, strokeDasharray: strokeDash?.join(' '), fill: 'none', strokeOpacity: .8, pointerEvents: 'none' })}
      {shape({ stroke: color, strokeWidth: width, strokeDasharray: strokeDash?.join(' '), fill: fill === 'none' ? 'transparent' : fill, fillOpacity })}
    </g>
  }
  return <g fill="none" fillRule="evenodd" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} fill={closed ? 'transparent' : 'none'} stroke={color === 'transparent' ? 'none' : '#fff'} strokeWidth={width + 2}
      strokeDasharray={strokeDash?.join(' ')} strokeOpacity=".8" />
    {rendered ? rendered.map((path, i) => <path key={i} d={path.d} stroke={path.stroke}
      strokeWidth={path.strokeWidth} fill={path.fill ?? 'none'}
      strokeDasharray={path.stroke === color ? strokeDash?.join(' ') : undefined}
      opacity={path.stroke === fill || path.fill === fill ? fillOpacity : 1} />) :
      <path d={d} stroke={color} strokeWidth={width} strokeDasharray={strokeDash?.join(' ')}
        fill={closed && fill === 'none' ? 'transparent' : fill} fillOpacity={fillOpacity} />}
  </g>
}

function Freehand({ object }: { object: CanvasObject }) {
  const data = useMemo(() => {
    const points = (object.points ?? []).map(([x, y], index) => [x, y, object.pressures?.[index] ?? .5])
    const outline = getStroke(points, { size: 2 * (object.stroke ?? 2.5),
      thinning: object.style?.pressure === 'constant' ? 0 : .55,
      simulatePressure: !object.pressures || object.style?.pressure === 'constant',
      smoothing: .6, streamline: .5, last: true })
    return outline.length ? 'M' + outline.map(point => point.join(',')).join(' L') + ' Z' : ''
  }, [object.points, object.stroke, object.pressures, object.style?.pressure])
  const fill = object.closed && object.points?.length
    ? pathFrom(object.points.map(([x, y]) => ({ x, y })), true) : undefined
  const color = markColor(object.color)
  return <>
    {fill && <StrokePath object={{ ...object, stroke: .5 }} d={fill} closed />}
    <path stroke="#fff" strokeOpacity=".8" strokeWidth={2} strokeLinejoin="round" paintOrder="stroke" fill={color} d={data} />
  </>
}

function Head({ tip, previous, head, object }: { tip: Point, previous: Point, head: Arrowhead, object: CanvasObject }) {
  if (head === 'none') return null
  const dx = tip.x - previous.x
  const dy = tip.y - previous.y
  const length = Math.hypot(dx, dy)
  const width = object.stroke ?? 2.5
  const size = Math.min(Math.max(12, width * 4), length)
  const color = markColor(object.color)
  const angle = Math.atan2(dy, dx) * 180 / Math.PI
  const open = head.endsWith('_outline') || head === 'arrow' || head === 'bar' || head.startsWith('cardinality')
  const outline = head.endsWith('_outline') ? 'var(--canvas-paper, white)' : 'none'
  const group = <g transform={`translate(${tip.x} ${tip.y}) rotate(${angle})`} stroke={color} strokeWidth={width}
    strokeLinecap="round" strokeLinejoin="round" fill={open ? outline : color}>
    {head === 'arrow' && <path d={`M${-size} ${-size / 2} L0 0 L${-size} ${size / 2}`} />}
    {head.startsWith('triangle') && <path d={`M0 0 L${-size} ${-size / 2} L${-size} ${size / 2} Z`} />}
    {head.startsWith('diamond') && <path d={`M0 0 L${-size / 2} ${-size / 2} L${-size} 0 L${-size / 2} ${size / 2} Z`} />}
    {head.startsWith('circle') && <circle cx={-size / 2} r={size / 2} />}
    {head === 'bar' && <path d={`M0 ${-size / 2} V${size / 2}`} />}
    {head.startsWith('cardinality') && <>
      {(head.includes('one') || head === 'cardinality_many') && <path d={`M${-size} ${-size / 2} V${size / 2}`} />}
      {head.includes('many') && <path d={`M0 ${-size / 2} L${-size} 0 L0 ${size / 2}`} />}
      {head === 'cardinality_exactly_one' && <path d={`M0 ${-size / 2} V${size / 2}`} />}
      {head.includes('zero') && <circle cx={-size * 1.6} r={size / 3} />}
    </>}
  </g>
  return length ? group : null
}

function shapePath(object: CanvasObject) {
  const { w, h } = object
  if (object.kind === 'rect') {
    const radius = object.style?.rounded === false ? 0 : Math.min(w / 2, h / 2, object.style?.rounded ? Math.min(w, h) * .14 : 4)
    return `M${radius} 0 H${w - radius} Q${w} 0 ${w} ${radius} V${h - radius} Q${w} ${h} ${w - radius} ${h} H${radius} Q0 ${h} 0 ${h - radius} V${radius} Q0 0 ${radius} 0 Z`
  }
  if (object.kind === 'diamond') {
    if (!object.style?.rounded) return `M${w / 2} 0 L${w} ${h / 2} L${w / 2} ${h} L0 ${h / 2} Z`
    return `M${w * .45} ${h * .05} Q${w / 2} ${-h * .05} ${w * .55} ${h * .05} L${w * .95} ${h * .45} Q${w * 1.05} ${h / 2} ${w * .95} ${h * .55} L${w * .55} ${h * .95} Q${w / 2} ${h * 1.05} ${w * .45} ${h * .95} L${w * .05} ${h * .55} Q${-w * .05} ${h / 2} ${w * .05} ${h * .45} Z`
  }
  const pie = object.pie
  if (pie && Math.abs(pie.end - pie.start) < 2 * Math.PI) {
    const x = (angle: number) => w / 2 + Math.cos(angle) * w / 2
    const y = (angle: number) => h / 2 + Math.sin(angle) * h / 2
    const sweep = pie.end - pie.start
    return `M${w / 2} ${h / 2} L${x(pie.start)} ${y(pie.start)} A${w / 2} ${h / 2} 0 ${Math.abs(sweep) > Math.PI ? 1 : 0} ${sweep >= 0 ? 1 : 0} ${x(pie.end)} ${y(pie.end)} Z`
  }
  return `M0 ${h / 2} A${w / 2} ${h / 2} 0 1 0 ${w} ${h / 2} A${w / 2} ${h / 2} 0 1 0 0 ${h / 2} Z`
}

export function Mark({ object, x, y, edges }: {
  object: CanvasObject, x: number, y: number, edges?: Point[]
}) {
  const opacity = (object.style?.opacity ?? 100) / 100
  if (edges) {
    // Keep the generated path relative to the first point, so moving an
    // unbound edge never changes its seeded rough shape.
    const start = edges[0]!
    const points = edges.map(point => ({ x: point.x - start.x, y: point.y - start.y }))
    const d = pathFrom(points, object.closed)
    return <g transform={`translate(${start.x} ${start.y})`} opacity={opacity} fill="none">
      <path className="canvas-line-hit" d={d} fill={object.closed ? 'transparent' : 'none'} />
      <StrokePath object={object} d={d} closed={object.closed} />
      <Head object={object} tip={points[0]!} previous={points[1]!} head={object.style?.start_head ?? 'none'} />
      <Head object={object} tip={points.at(-1)!} previous={points.at(-2)!}
        head={object.style?.end_head ?? (object.kind === 'line' ? 'none' : 'arrow')} />
    </g>
  }
  return <g opacity={opacity} transform={`translate(${x} ${y})`}>
    <g transform={svgTransform(object)}>
      {object.kind === 'draw' ? <Freehand object={object} /> : <StrokePath object={object} d={shapePath(object)} closed native={!object.pie && !(object.kind === 'diamond' && object.style?.rounded)} />}
    </g>
  </g>
}

export function markProps(object: CanvasObject, byId: Map<string, CanvasObject>) {
  const bounds = worldBounds(object, byId)
  return { object, x: bounds.x, y: bounds.y, edges: line(object) ? lineRoute(object, bounds, byId) : undefined }
}

// Pass resolved geometry so moving a parent updates its children without
// invalidating every unrelated mark when the draft map changes.
const SavedMark = memo(function SavedMark({ clipPath, stale, overviewScale, ...props }: ReturnType<typeof markProps> & {
  clipPath?: string, stale: boolean, overviewScale?: number
}) {
  const { object } = props
  const label = shapeLabel(object) && object.text
  const bounds = props.edges ? boundsOfPoints(props.edges) : { x: props.x, y: props.y, w: object.w, h: object.h }
  const tiny = overviewScale && Math.max(bounds.w, bounds.h) * overviewScale < 1.5
  const title = [label, stale && 'Created on an earlier artifact revision'].filter(Boolean).join('\n')
  return <g role="graphics-symbol" aria-label={label ? `${object.kind}, ${label}` : object.kind}
    data-object={object.id} data-kind={object.kind} clipPath={clipPath}>
    {title && <title>{title}</title>}
    {tiny ? <circle cx={bounds.x + bounds.w / 2} cy={bounds.y + bounds.h / 2} r={.8 / overviewScale}
      fill={markColor(object.color)} opacity={(object.style?.opacity ?? 100) / 100} /> : <Mark {...props} />}
  </g>
}, (a, b) => a.object === b.object && a.x === b.x && a.y === b.y && a.clipPath === b.clipPath && a.stale === b.stale && a.overviewScale === b.overviewScale &&
  (a.edges === b.edges || !!a.edges && !!b.edges && a.edges.length === b.edges.length &&
    a.edges.every((point, i) => point.x === b.edges![i]!.x && point.y === b.edges![i]!.y)))

type LayerProps = {
  scale?: number
  objects: CanvasObject[]
  byId: Map<string, CanvasObject>
  moving: ReadonlyMap<string, CanvasObject>
  staleRevision: (object: CanvasObject) => boolean
}

function isVisibleMark(object: CanvasObject, overviewScale?: number) {
  return line(object) || ['draw', 'rect', 'ellipse', 'diamond'].includes(object.kind) ||
    overviewScale !== undefined && ['note', 'text'].includes(object.kind) && Math.max(object.w, object.h) * overviewScale < 1.5
}

const SavedMarks = memo(function SavedMarks({ objects, byId, moving, staleRevision, scale }: LayerProps) {
  const clipId = useId()
  const marks = objects.filter(object => isVisibleMark(object, scale)).sort(layerOrder)
  return <>
    <defs>{[...new Map(marks.flatMap(object => { const frame = clippingFrame(object, byId); return frame ? [[frame.id, frame] as const] : [] })).values()].map(frame =>
      <clipPath key={frame.id} id={`${clipId}-${frame.id}`} clipPathUnits="userSpaceOnUse">
        <rect x={frame.x} y={frame.y} width={frame.w} height={frame.h} />
      </clipPath>)}</defs>
    {marks.map(object => {
      const frame = !moving.has(object.id) && clippingFrame(object, byId)
      return <SavedMark key={object.id} {...markProps(object, byId)} overviewScale={scale && scale < .01 ? scale : undefined} stale={staleRevision(object)}
        clipPath={frame ? `url(#${clipId}-${frame.id})` : undefined} />
    })}
  </>
})

export function MarkLayer({ draft, ...layer }: LayerProps & { draft?: CanvasObject }) {
  const layers = useLayerMap()
  const clipId = useId()
  if (layers) {
    const marks = layer.objects.filter(object => isVisibleMark(object, layer.scale))
    return <>
      {marks.map(object => {
        const frame = !layer.moving.has(object.id) && clippingFrame(object, layer.byId)
        const id = `${clipId}-${object.id}`
        return <svg key={object.id} className="canvas-marks" style={{ zIndex: layers.get(object.id) }}>
          {frame && <defs><clipPath id={id} clipPathUnits="userSpaceOnUse">
            <rect x={frame.x} y={frame.y} width={frame.w} height={frame.h} />
          </clipPath></defs>}
          <SavedMark {...markProps(object, layer.byId)} overviewScale={layer.scale && layer.scale < .01 ? layer.scale : undefined} stale={layer.staleRevision(object)} clipPath={frame ? `url(#${id})` : undefined} />
        </svg>
      })}
      {draft && draft.kind !== 'frame' && <svg className="canvas-marks" style={{ zIndex: 8191 }}>
        <g className="canvas-draft"><Mark {...markProps(draft, layer.byId)} /></g></svg>}
    </>
  }
  return <svg className="canvas-marks">
    <SavedMarks {...layer} />
    {draft && draft.kind !== 'frame' && <g className="canvas-draft"><Mark {...markProps(draft, layer.byId)} /></g>}
  </svg>
}

export function RotationHandle() {
  return <span className="canvas-rotate" data-rotate aria-hidden="true" />
}

export function ResizeHandle({ cornerOnly = false }: { cornerOnly?: boolean }) {
  const directions = cornerOnly ? ['se'] : ['se', 's', 'sw', 'w', 'nw', 'n', 'ne', 'e']
  return <>{directions.map(direction =>
    <span key={direction} className="canvas-resize" data-resize={direction} aria-hidden="true" />)}</>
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
function TextEditor({ label, initial, fit, caret, sticky, onSave, onCancel, onHeight }: {
  label: string
  initial?: string
  fit?: boolean
  caret?: number
  sticky?: boolean
  onSave: (text: string) => void
  onCancel: () => void
  onHeight?: (height: number) => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  const startingText = useRef('')
  const [dirty, setDirty] = useState(false)
  function measure() {
    const element = field.current
    if (!element) return
    let height = contentHeight(element)
    if (sticky) {
      element.style.fontSize = ''
      const chosen = parseFloat(getComputedStyle(element).fontSize)
      const available = element.clientHeight
      height = contentHeight(element)
      if (height > available) {
        let low = Math.min(8, chosen), high = chosen
        for (let i = 0; i < 8; i++) { const middle = (low + high) / 2; element.style.fontSize = middle + 'px'; if (contentHeight(element) <= available) low = middle; else high = middle }
        element.style.fontSize = low + 'px'
        height = contentHeight(element)
      }
    }
    if (fit) element.style.height = height + 'px'
    onHeight?.(height)
  }
  useLayoutEffect(() => {
    startingText.current = field.current?.value ?? ''
    measure()
  }, [])
  useLayoutEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { if (!done.current) event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  function save(element: HTMLTextAreaElement) {
    if (done.current) return
    if (new TextEncoder().encode(element.value).length > 16_384) { element.setCustomValidity('Text exceeds the 16 KB limit. Shorten it to save.'); element.reportValidity(); return }
    done.current = true
    onSave(element.value)
  }
  return <textarea ref={field} dir="auto" data-ui aria-label={label} autoFocus maxLength={16_384} spellCheck={false}
    defaultValue={initial} onInput={event => {
      event.currentTarget.setCustomValidity('')
      setDirty(event.currentTarget.value !== startingText.current)
      measure()
    }}
    onFocus={event => {
      const end = Math.min(caret ?? event.currentTarget.value.length, event.currentTarget.value.length)
      event.currentTarget.setSelectionRange(end, end)
    }}
    onBlur={event => save(event.currentTarget)}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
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

export const markFonts = {
  hand: 'Kalam, cursive',
  sans: '"Instrument Sans", system-ui, sans-serif',
  mono: 'ui-monospace, monospace',
  serif: 'Georgia, serif',
}

function textStyle(object: CanvasObject): CSSProperties {
  return {
    '--object-font-family': object.style?.font_name ? `"${object.style.font_name}", ${markFonts[object.style.font ?? 'sans']}` : object.style?.font && markFonts[object.style.font],
    textAlign: object.style?.align,
    '--object-font-weight': object.style?.font === 'hand' ? 400 : undefined,
    '--object-vertical-align': object.style?.vertical_align === 'middle' ? 'center' : object.style?.vertical_align === 'bottom' ? 'flex-end' : 'flex-start',
    alignItems: object.style?.vertical_align === 'top' ? 'flex-start' : object.style?.vertical_align === 'bottom' ? 'flex-end' : undefined,
    transform: line(object) ? undefined : objectTransform(object),
    transformOrigin: "center",
    opacity: (object.style?.opacity ?? 100) / 100,
  } as CSSProperties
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
  editor?: { caret?: number, onSave: (text: string) => void, onCancel: () => void, onHeight: (height: number) => void }
}) {
  const layer = useObjectLayer(object.id)
  const note = object.kind === 'note'
  return <article className={'canvas-object ' + (note ? 'canvas-note' : 'canvas-text')}
    data-kind={object.kind} data-object={object.id} data-selected={selected || undefined} data-editing={!!editor || undefined}
    style={{ ...scale && zoomStyle(scale), zIndex: layer, left: x, top: y, width: object.w, height: object.h, clipPath, ...textStyle(object),
      background: object.style?.background,
      ...object.font_size && { '--object-font-size': object.font_size + 'px' },
      color: object.style?.text_color ?? (!note && object.color ? markColor(object.color) : undefined),
      backgroundColor: object.style?.background ?? (note && object.color ? `color-mix(in srgb, ${object.color} 45%, #fff9e9)` : undefined) }}>
    {editor ? <TextEditor label={note ? 'Edit sticky note' : 'Edit text'} initial={object.text} sticky={note}
      {...editor} /> :
      <NoteContent object={object} fit={note} title={staleRevision ? 'Created on an earlier artifact revision' : canEdit ? 'Double-click to edit' : undefined}/>}
    {selected && canEdit && !editor && !object.locked && <><ResizeHandle /><RotationHandle /></>}
  </article>
})

export function shapeLabel(object: CanvasObject) {
  return object.kind in shapeInsets || line(object)
}

// The height a shape needs so its label fits inside the visible outline.
export function shapeHeight(object: CanvasObject, content: number) {
  return (content + 16) / (shapeInsets[object.kind] ?? 1)
}

// Older or manually resized shapes may have less room than their text needs.
// Fit their display font without changing the chosen font or persisted geometry.
function fitLabel(element: HTMLDivElement, floor = 12) {
  element.style.fontSize = ''
  element.style.removeProperty('--label-lines')
  element.style.removeProperty('--label-marker-size')
  delete element.dataset.overflow
  const fits = () => element.scrollHeight <= element.clientHeight && element.scrollWidth <= element.clientWidth
  if (fits()) return

  const chosen = parseFloat(getComputedStyle(element).fontSize)
  const minimum = Math.min(floor, chosen)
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

function NoteContent({ object, fit, title }: { object: CanvasObject, fit: boolean, title?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { if (fit && ref.current) fitLabel(ref.current, 8) }, [object.text, object.w, object.h, object.font_size, object.style?.font, fit])
  return <div ref={ref} dir="auto" className="canvas-text-content" title={title}>{object.text || (fit ? 'Sticky note' : 'Text')}</div>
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
  return <div ref={field} dir="auto">{text}</div>
}

export function ShapeLabel({ object, bounds, editing, clipPath, onSave, onCancel, onHeight, movable, caret }: {
  object: CanvasObject
  bounds: Bounds
  editing: boolean
  caret?: number
  movable?: boolean
  clipPath?: string
  onSave: (text: string) => void
  onCancel: () => void
  onHeight?: (height: number) => void
}) {
  const layer = useObjectLayer(object.id)
  if (!editing && !object.text) return null
  const inset = shapeInsets[object.kind] ?? 1
  const padding = inset < 1 ? `${bounds.h * (1 - inset) / 2}px ${bounds.w * (1 - inset) / 2}px` : undefined
  return <div className="canvas-shape-label" data-kind={object.kind} data-editing={editing || undefined} data-object={movable && !editing ? object.id : undefined} data-label-position={movable && !editing || undefined}
    style={{ zIndex: layer, left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, clipPath, padding, ...textStyle(object),
      ...object.font_size && { '--object-font-size': object.font_size + 'px' },
      color: object.style?.text_color ?? (object.color ? markColor(object.color) : undefined) }}>
    {editing ? <TextEditor fit label="Edit shape label" initial={object.text} caret={caret}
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

export function SelectionMarks({ scale, selected, collaborators, objects, canResize, viewport }: {
  scale: number
  selected: string[], collaborators: Presence[], objects: Map<string, CanvasObject>, canResize: boolean, viewport?: Bounds
}) {
  const roots = transformRoots(selected, objects)
  const group = canResize ? transformBounds(roots, objects) : undefined
  function outlines(ids: string[], person?: Presence) {
    return ids.flatMap(id => {
      const object = objects.get(id)
      if (!object || object.kind === 'thread' || !person && ['artifact', 'canvas', 'note', 'text', 'frame', 'image'].includes(object.kind)) return []
      const bounds = !person && object.angle && !line(object) && !clippingFrame(object, objects) ? worldBounds(object, objects) : clippedBounds(object, objects)
      if (!bounds || viewport && !intersects(bounds, viewport)) return []
      const color = person && personColor(person)
      const style = { ...zoomStyle(scale), left: bounds.x - 3, top: bounds.y - 3, width: bounds.w + 6, height: bounds.h + 6,
        '--collaborator': color, transformOrigin: 'center', transform: !person && !line(object) ? objectTransform(object) : undefined } as CSSProperties
      return [<div key={id} data-object={id} className={person ? 'canvas-remote-selection' : 'canvas-selection'} style={style}>
        {!person && canResize && !group && !object.locked && ['rect', 'ellipse', 'diamond', 'draw'].includes(object.kind) && <><ResizeHandle /><RotationHandle /></>}
      </div>]
    })
  }
  return <>{collaborators.map(person => <div key={person.session}>{outlines(person.selection ?? [], person)}</div>)}
    {outlines(selected)}
    {group && <div className="canvas-selection canvas-group-transform" data-group-transform
      style={{ ...zoomStyle(scale), left: group.x - 3, top: group.y - 3, width: group.w + 6, height: group.h + 6 }}>
      <ResizeHandle />{canRotate(roots) && <RotationHandle />}
    </div>}
  </>
}

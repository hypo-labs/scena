import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowRight, FileCode2, Image, Maximize, MessageCircle, Minus, PanelsTopLeft, Pencil,
  Plus, RefreshCw, StickyNote, X, Globe,
} from 'lucide-react'
import {
  clippedBounds, clippingFrame, fitCamera, formatZoom, frameClipPath, labelBounds,
  line, worldBounds, worldPoint, zoomAt,
} from '../canvas/geometry'
import { LayerProvider, useLayers } from '../canvas/layers'
import { MarkLayer, markFonts, objectTransform } from '../canvas/marks'
import {
  MAX_BOARD_CONTENT_BYTES, MAX_BOARD_OBJECTS, validBackground, validObject,
  type Camera, type CanvasObject, type Point,
} from '../canvas/model'
import { requestId } from '../request-id'
import { failure, nextOffset, rows, str, type Call, type Data } from './tools'
import './canvas.css'

type Props = {
  data: Data
  tools: boolean
  call: Call
  openReview: (id: string) => void
  openCanvas: (id: string) => void
  replaceCanvas: (data: Data) => void
}
type Snapshot = {
  version: number, background?: string, objects: CanvasObject[], edit: boolean, comment: boolean
}

// A tool result can be a mutation receipt, a page in the middle of a canvas,
// or the first page. Only combine consecutive rows from one version.
async function readSnapshot(data: Data, call: Call, signal: AbortSignal): Promise<Snapshot> {
  const canvas_id = str(data.canvas_id)
  const version = data.version
  if (!canvas_id || typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) {
    throw new Error('Missing canvas ID or version.')
  }
  const read = (offset: number, snapshot?: string) =>
    call('read_canvas', { canvas_id, version, offset, limit: 50, ...snapshot && { snapshot } })
  const first = data.objects !== undefined && !data.offset ? data : await read(0)
  const snapshot = str(first.snapshot)
  const objects = new Map<string, CanvasObject>()
  let page = first
  let offset = 0
  let fragment = ''
  let id = ''
  let bytes = 0
  const encoder = new TextEncoder()
  for (;;) {
    signal.throwIfAborted()
    if (page.canvas_id !== canvas_id || page.version !== version ||
      (snapshot && page.snapshot !== snapshot) || (page.offset ?? offset) !== offset) {
      throw new Error('The canvas changed while loading.')
    }
    const batch = rows(page.objects)
    bytes += encoder.encode(JSON.stringify(batch)).length
    if (bytes > 2 * MAX_BOARD_CONTENT_BYTES || batch.length > 50) {
      throw new Error('This canvas is too large. Open it in Scena.')
    }
    for (const row of batch) {
      let object: unknown = row
      if ('json_fragment' in row) {
        if (!str(row.json_fragment) || !str(row.id) || (fragment && row.id !== id) || typeof row.last !== 'boolean') {
          throw new Error('Invalid canvas fragment.')
        }
        id = str(row.id)
        fragment += row.json_fragment
        if (!row.last) continue
        object = JSON.parse(fragment)
        fragment = ''
      }
      if (fragment || !validObject(object) || (id && object.id !== id) || !/^[\w-]{1,128}$/.test(object.id) ||
        objects.has(object.id) || objects.size >= MAX_BOARD_OBJECTS || (object.points?.length ?? 0) > 2048 ||
        [object.x, object.y, object.w, object.h].some(n => Math.abs(n) > 10_000_000)) {
        throw new Error('Invalid canvas object.')
      }
      objects.set(object.id, object)
      id = ''
    }
    const next = nextOffset(page.next_offset, offset)
    if (next === null) break
    if (next !== offset + batch.length || next > MAX_BOARD_OBJECTS * 2) throw new Error('Incomplete canvas page.')
    offset = next
    page = await read(offset, snapshot)
  }
  if (fragment) throw new Error('Incomplete canvas object.')
  const edit = first.can_write === true && first.role === 'editor'
  const comment = first.can_comment === undefined ? edit :
    first.can_comment === true && (first.role === 'editor' || first.role === 'commenter')
  return {
    version, background: validBackground(first.background) ? first.background : undefined,
    objects: [...objects.values()], edit, comment,
  }
}

export function Canvas(props: Props) {
  const { data, call, replaceCanvas, tools } = props
  const lifetime = useRef<AbortController>(undefined)
  const [refreshing, setRefreshing] = useState(false)
  const [board, setBoard] = useState<Snapshot>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    const unavailable = async () => { throw new Error('Open this canvas in Scena to load the full view.') }
    readSnapshot(data, tools ? call : unavailable, controller.signal).then(result => {
      if (!controller.signal.aborted) setBoard(result)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(failure(reason))
    })
    return () => controller.abort()
  }, [data, call, tools])

  function saved(result: Data) {
    if (lifetime.current && !lifetime.current.signal.aborted) replaceCanvas(result)
  }

  async function reload() {
    setRefreshing(true)
    setError('')
    try {
      const result = await call('read_canvas', { canvas_id: data.canvas_id })
      if (result.canvas_id !== data.canvas_id) throw new Error('Unexpected canvas response.')
      saved(result)
    } catch (reason) {
      setError(failure(reason))
      setRefreshing(false)
    }
  }
  if (error) return <div className="mc-status">
    <span role="alert">{error}</span>
    {tools && <button onClick={reload}><RefreshCw /> Reload canvas</button>}
  </div>
  if (!board || refreshing) return <div className="mc-status" role="status">Loading canvas…</div>
  return <Workspace {...props} board={board} replaceCanvas={saved} reload={reload} />
}

function label(object: CanvasObject) {
  if (object.kind === 'thread') return 'Thread · ' + (object.messages?.[0]?.text || 'Deleted comment')
  return object.text?.trim() || (object.kind === 'artifact' ? 'Review' : object.kind[0]!.toUpperCase() + object.kind.slice(1))
}

const icons = { artifact: FileCode2, canvas: PanelsTopLeft, image: Image, embed: Globe }
const noMoving = new Map<string, CanvasObject>()
const noRevisionCheck = () => false

// Render drawing primitives in the same coordinate system as Scena. Media and
// nested documents stay inert until the reviewer chooses to open a placement.
const Contents = memo(function Contents({ objects, byId, selection, select }: {
  objects: CanvasObject[], byId: Map<string, CanvasObject>, selection: string, select: (id: string) => void
}) {
  const layers = useLayers(objects)
  let pin = 0
  return <LayerProvider value={layers}>
    <MarkLayer objects={objects} byId={byId} moving={noMoving} staleRevision={noRevisionCheck} />
    {objects.map(object => {
      const { id, kind, style } = object
      const thread = kind === 'thread'
      const edge = line(object)
      if (edge && !object.text) return null
      const bounds = edge ? labelBounds(object, byId) : worldBounds(object, byId)
      const Icon = kind === 'artifact' || kind === 'canvas' || kind === 'image' || kind === 'embed' ? icons[kind] : null
      const title = label(object)
      const card = kind === 'note' || kind === 'text' || kind === 'frame'
      const color = object.color && /^(#[\da-f]{3,8}|[a-z]+)$/i.test(object.color) ? object.color : undefined
      const placement: CSSProperties = {
        left: bounds.x, top: bounds.y, width: thread ? undefined : bounds.w, height: thread ? undefined : bounds.h,
        zIndex: thread ? 8192 : layers?.get(id),
        clipPath: frameClipPath(bounds, clippingFrame(object, byId), object),
        transform: thread || edge ? undefined : objectTransform(object),
        opacity: (style?.opacity ?? 100) / 100,
        color: style?.text_color ?? (kind === 'text' ? color : undefined),
        backgroundColor: card ? style?.background ?? (kind === 'note' && color ? 'color-mix(in srgb, ' + color + ' 45%, #fff9e9)' : undefined) : undefined,
        fontSize: object.font_size, fontFamily: style?.font && markFonts[style.font], textAlign: style?.align,
      }
      return <button key={id} className="mc-object" data-kind={kind} data-media={Icon ? true : undefined}
        style={placement} onClick={() => select(id)} aria-label={title} title={title} aria-pressed={id === selection}>
        {thread ? <><MessageCircle />{++pin}</> : Icon ? <><Icon /><span>{title}</span></> :
          <span dir="auto">{object.text}</span>}
      </button>
    })}
  </LayerProvider>
})

function Workspace({ data, board, tools, call, openReview, openCanvas, replaceCanvas, reload }: Props & {
  board: Snapshot, reload: () => void
}) {
  const stage = useRef<HTMLDivElement>(null)
  const pan = useRef<{ id: number, start: Point, camera: Camera, moved: boolean }>(undefined)
  const [size, setSize] = useState({ w: 480, h: 320 })
  const [manual, setManual] = useState<Camera>()
  const [selection, select] = useState(str(data.thread_id))
  const [mode, compose] = useState<'note' | 'edit' | 'comment'>()
  const { objects } = board
  const byId = useMemo(() => new Map(objects.map(object => [object.id, object])), [objects])
  const bounds = useMemo(() => objects.flatMap(item => clippedBounds(item, byId) ?? []), [byId, objects])
  const camera = manual ?? fitCamera(bounds, size.w, size.h, { x: 56, y: 52 })
  const point = { x: size.w / 2, y: size.h / 2 }
  const selected = byId.get(selection)
  const box = selected && worldBounds(selected, byId)
  const canvas_id = str(data.canvas_id)

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ w: entry.contentRect.width, h: entry.contentRect.height - 56 })
    })
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [])

  function focus(id: string) {
    select(id)
    const item = byId.get(id)
    setManual(item ? fitCamera([clippedBounds(item, byId) ?? worldBounds(item, byId)], size.w, size.h) : undefined)
  }

  return <section className="mc-board" aria-label="Canvas">
    <div className="mc-view">
      <div ref={stage} className="mc-stage" tabIndex={0} aria-label="Drag or use arrow keys to pan"
        style={{ backgroundColor: board.background, backgroundPosition: `${-camera.x * camera.zoom}px ${-camera.y * camera.zoom}px` }}
        onKeyDown={e => {
          if (e.key === 'Escape' && !mode) select('')
          if (!['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return
          e.preventDefault()
          const step = 40 / camera.zoom
          setManual({ ...camera, x: camera.x + (e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0),
            y: camera.y + (e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0) })
        }}
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return
          pan.current = { id: e.pointerId, start: { x: e.clientX, y: e.clientY }, camera, moved: false }
          const target = e.target instanceof Element && e.target.closest('button') || e.currentTarget
          target.setPointerCapture(e.pointerId)
        }}
        onPointerMove={e => {
          const drag = pan.current
          if (!drag || drag.id !== e.pointerId || !e.buttons) return
          const dx = e.clientX - drag.start.x, dy = e.clientY - drag.start.y
          if (!drag.moved && Math.hypot(dx, dy) < 4) return
          drag.moved = true
          const { x, y, zoom } = drag.camera
          setManual({ x: x - dx / zoom, y: y - dy / zoom, zoom })
        }}
        onClickCapture={e => {
          if (mode || (e.detail && pan.current?.moved)) e.stopPropagation()
          else if (e.target === e.currentTarget) select('')
        }}>
        {!objects.length && <div className="mc-status"><PanelsTopLeft />This canvas is empty.</div>}
        <div className="mc-world" style={{
          transform: `scale(${camera.zoom}) translate(${-camera.x}px, ${-camera.y}px)`,
          '--inverse': 1 / camera.zoom,
        } as CSSProperties}>
          <Contents objects={objects} byId={byId} selection={selection} select={select} />
        </div>
      </div>
      <div className="mc-dock">
        <button aria-label="Zoom out" title="Zoom out" onClick={() => setManual(zoomAt(camera, .8, point))}><Minus /></button>
        <button aria-label="Actual size" title="Actual size" onClick={() => setManual(zoomAt(camera, 1 / camera.zoom, point))}>{formatZoom(camera.zoom)}</button>
        <button aria-label="Zoom in" title="Zoom in" onClick={() => setManual(zoomAt(camera, 1.25, point))}><Plus /></button>
        <button aria-label="Fit canvas" title="Fit canvas" onClick={() => setManual(undefined)}><Maximize /></button>
      </div>
    </div>
    <div className="mc-controls">
      <select aria-label="Canvas objects" value={selection} disabled={!!mode} onChange={e => focus(e.target.value)}>
        <option value="">{objects.length} {objects.length === 1 ? 'object' : 'objects'}</option>
        {objects.map(item => <option key={item.id} value={item.id}>{label(item).slice(0, 80)}</option>)}
      </select>
      {tools && !mode && selected?.kind === 'artifact' && selected.review &&
        <button className="primary" onClick={() => openReview(selected.review!)}>Open review <ArrowRight /></button>}
      {tools && !mode && selected?.kind === 'canvas' && selected.board &&
        <button className="primary" onClick={() => openCanvas(selected.board!)}>Open canvas <ArrowRight /></button>}
      {tools && !mode && <>
        {board.comment && <button aria-label={selected?.kind === 'thread' ? 'Reply' : 'Comment'} title="Comment"
          onClick={() => compose('comment')}><MessageCircle /></button>}
        {board.edit && selected?.kind === 'note' && !selected.locked &&
          <button aria-label="Edit note" title="Edit note" onClick={() => compose('edit')}><Pencil /></button>}
        {board.edit && <button aria-label="Add note" title="Add note" onClick={() => compose('note')}><StickyNote /></button>}
        <button aria-label="Reload canvas" title="Reload canvas" onClick={reload}><RefreshCw /></button>
      </>}
    </div>
    {selected && box && !mode && <div className="mc-detail">
      <small>{selected.kind} · {Math.round(box.w)} × {Math.round(box.h)} · x {Math.round(box.x)}, y {Math.round(box.y)}
        {selected.resolved && ' · Resolved'}{selected.revision && ' · ' + selected.revision.slice(0, 10)}</small>
      {selected.text && <div dir="auto">{selected.text}</div>}
      {selected.messages?.map((message, i) => <div key={i}>
        <strong>{message.name}</strong> {message.deleted ? 'Deleted comment' : message.text}
      </div>)}
    </div>}
    {tools && mode && <Composer mode={mode} selected={selected} position={worldPoint(point, camera)} call={call}
      canvas_id={canvas_id} version={board.version} saved={replaceCanvas} cancel={() => compose(undefined)} />}
  </section>
}

function Composer({ mode, selected, position, call, canvas_id, version, saved, cancel }: {
  mode: 'note' | 'edit' | 'comment', selected?: CanvasObject, position: Point, call: Call,
  canvas_id: string, version: number, saved: (result: Data) => void, cancel: () => void
}) {
  const [body, setBody] = useState(mode === 'edit' ? selected?.text ?? '' : '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(requestId)
  const comment = mode === 'comment'
  const limit = comment ? 4096 : 16384
  const oversize = new TextEncoder().encode(body.trim()).length > limit
  const title = comment ? selected?.kind === 'thread' ? 'Reply as agent' : 'Comment as agent' :
    mode === 'edit' ? 'Edit note' : 'Add note at view center'
  async function submit() {
    if (busy || !body.trim() || oversize) return
    setBusy(true)
    setError('')
    try {
      const base = { canvas_id, version }
      const target = !selected ? position : selected.kind === 'thread' ? { thread_id: selected.id } :
        { anchor: selected.id, x: selected.w / 2, y: selected.h / 2 }
      const note = mode === 'edit' ? selected : {
        kind: 'note', id: attempt, x: Math.round(position.x - 100), y: Math.round(position.y - 80), w: 200, h: 160,
      }
      const result = comment
        ? await call('comment_canvas', { ...base, ...target, body: body.trim(), attempt })
        : await call('edit_canvas', { ...base, put: [{ ...note, text: body.trim() }] })
      if (result.canvas_id !== canvas_id || !Number.isSafeInteger(result.version)) throw new Error('Unexpected canvas response.')
      saved(result)
    } catch (reason) {
      setError(failure(reason))
      setBusy(false)
    }
  }
  return <div className="mc-compose">
    <textarea autoFocus rows={2} maxLength={limit} aria-label={title} placeholder={title}
      value={body} disabled={busy} onChange={e => { setBody(e.target.value); if (error) { setAttempt(requestId()); setError('') } }} />
    <button type="button" className="primary" onClick={submit} disabled={busy || !body.trim() || oversize}>
      {comment ? 'Post as agent' : 'Save'}</button>
    <button type="button" disabled={busy} aria-label="Cancel" onClick={cancel}><X /></button>
    {oversize && <span role="alert">Shorten the text to {limit} bytes.</span>}
    {error && <span role="alert">{error}</span>}
  </div>
}

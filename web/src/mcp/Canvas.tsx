import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  ArrowRight, FileCode2, Image, Maximize, MessageCircle, Minus, PanelsTopLeft, Pencil,
  Plus, RefreshCw, StickyNote, X, Globe, Type, Square, Circle, Diamond, Copy, Trash2, PenLine, MoveDiagonal2, Hand,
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
import { reparentMoved } from '../canvas/structure'
import { requestId } from '../request-id'
import { failure, nextOffset, rows, str, type Call, type Data } from './tools'
import { resizeObject, useCanvasGestures, type Drawing } from './canvas-gestures'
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
      page.role !== first.role || page.can_write !== first.can_write || page.can_comment !== first.can_comment ||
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
    if (!snapshot || next !== offset + batch.length || next > MAX_BOARD_OBJECTS * 2) throw new Error('Incomplete canvas page.')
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

type View = { camera?: Camera, selection: string }

export function Canvas(props: Props) {
  const { data, call, replaceCanvas, tools } = props
  const lifetime = useRef<AbortController>(undefined)
  const [refreshing, setRefreshing] = useState(false)
  const [loaded, setLoaded] = useState<{ source: Data, board: Snapshot, controller: AbortController }>()
  const [view, setView] = useState<View>({ selection: str(data.thread_id) })
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    setError('')
    setRefreshing(false)
    const unavailable = async () => { throw new Error('Open this canvas in Scena to load the full view.') }
    readSnapshot(data, tools ? call : unavailable, controller.signal).then(result => {
      if (!controller.signal.aborted) setLoaded({ source: data, board: result, controller })
    }).catch(reason => {
      if (!controller.signal.aborted) setError(failure(reason) || 'Canvas request failed.')
    })
    return () => controller.abort()
  }, [data, call, tools])

  function saved(result: Data, next?: View) {
    if (!lifetime.current || lifetime.current.signal.aborted || (next && lifetime.current !== loaded?.controller)) return
    setView(next ?? { selection: str(result.thread_id) })
    replaceCanvas(result)
  }

  async function checkLatest(original: CanvasObject) {
    if (!loaded || !tools) throw new Error('Canvas unavailable.')
    const { controller, board } = loaded
    const result = await call('read_canvas', { canvas_id: data.canvas_id })
    controller.signal.throwIfAborted()
    if (result.canvas_id !== data.canvas_id) throw new Error('Unexpected canvas response.')
    const latest = await readSnapshot(result, call, controller.signal)
    controller.signal.throwIfAborted()
    const target = latest.objects.find(item => item.id === original.id)
    if (latest.version < board.version || !latest.edit || !target || !canChange(target) ||
      target.kind !== original.kind || target.text !== original.text) {
      throw new Error('The object changed or is no longer editable. Copy your draft before canceling.')
    }
    setLoaded({ ...loaded, board: latest })
  }

  async function reload() {
    const current = lifetime.current
    setRefreshing(true)
    setError('')
    try {
      const result = await call('read_canvas', { canvas_id: data.canvas_id })
      if (lifetime.current !== current) return
      if (result.canvas_id !== data.canvas_id) throw new Error('Unexpected canvas response.')
      saved(result)
    } catch (reason) {
      if (lifetime.current !== current || current?.signal.aborted) return
      setError(failure(reason) || 'Canvas request failed.')
      setRefreshing(false)
    }
  }
  if (error) return <div className="mc-status">
    <span role="alert">{error}</span>
    {tools && <button onClick={reload}><RefreshCw /> Reload canvas</button>}
  </div>
  if (loaded?.source !== data || refreshing) return <div className="mc-status" role="status">Loading canvas…</div>
  return <Workspace {...props} board={loaded.board} view={view} checkLatest={checkLatest} saved={saved} reload={reload} />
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
      return <button key={id} data-id={id} className="mc-object" data-kind={kind} data-media={Icon ? true : undefined}
        style={placement} onClick={() => select(id)} aria-label={title} title={title} aria-pressed={id === selection}>
        {thread ? <><MessageCircle />{++pin}</> : Icon ? <><Icon /><span>{title}</span></> :
          <span dir="auto">{object.text}</span>}
      </button>
    })}
  </LayerProvider>
})

const drawingTools = [
  ['rect', 'Rectangle', Square], ['ellipse', 'Ellipse', Circle], ['diamond', 'Diamond', Diamond], ['draw', 'Freehand', PenLine],
] as const
const palette = [
  ['Amber', '#ffe69e', '#925d09'], ['Mint', '#beebd3', '#197449'], ['Blue', '#c1defb', '#245ead'],
  ['Rose', '#ffcdd2', '#b32f4c'], ['Lilac', '#e2d3ff', '#7448ac'],
] as const
type Mode = 'note' | 'text' | 'edit' | 'comment' | 'delete'
const canChange = (object: CanvasObject) => !object.locked && !object.group &&
  ['note', 'text', 'rect', 'ellipse', 'diamond', 'draw'].includes(object.kind)

function Workspace({ data, board, tools, call, openReview, openCanvas, saved, reload, checkLatest, view }: Props & {
  checkLatest: (original: CanvasObject) => Promise<void>
  board: Snapshot, reload: () => void, saved: (result: Data, view: View) => void, view: View
}) {
  const stage = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 480, h: 320 })
  const [manual, setManual] = useState(view.camera)
  const [selection, select] = useState(view.selection)
  const [mode, compose] = useState<Mode>()
  const [drawing, draw] = useState<Drawing>()
  const [hand, setHand] = useState(false)
  const [draft, preview] = useState<CanvasObject>()
  const [body, setBody] = useState('')
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(requestId)
  const [position, place] = useState<Point>()
  const writing = useRef(false)
  const objects = useMemo(() => {
    if (!draft) return board.objects
    return board.objects.some(o => o.id === draft.id) ? board.objects.map(o => o.id === draft.id ? draft : o) :
      [...board.objects, draft]
  }, [board, draft])
  const byId = useMemo(() => new Map(objects.map(object => [object.id, object])), [objects])
  // Keep the fitted camera stable while a drag changes the preview bounds.
  const camera = useMemo(() => {
    if (manual) return manual
    const map = new Map(board.objects.map(object => [object.id, object]))
    const bounds = board.objects.flatMap(item => clippedBounds(item, map) ?? [])
    return fitCamera(bounds, size.w, size.h, { x: 56, y: 52 })
  }, [manual, board, size])
  const point = { x: size.w / 2, y: size.h / 2 }
  const selected = byId.get(selection)
  const box = selected && worldBounds(selected, byId)
  const canvas_id = str(data.canvas_id)
  const edit = tools && board.edit
  const editable = edit && selected && canChange(selected)
  const resize = editable && !selected.angle && selected.kind !== 'draw' && !selected.frame && !selected.anchor
  const removable = editable && !board.objects.some(o => [o.anchor, o.frame, o.from, o.to].includes(selection))
  const placement = position ?? worldPoint(point, camera)
  const comment = mode === 'comment'
  const creating = mode === 'text' || mode === 'note'
  const limit = comment ? 4096 : 16384
  const oversize = new TextEncoder().encode(body.trim()).length > limit
  const title = comment ? selected?.kind === 'thread' ? 'Reply as agent' : 'Comment as agent' :
    mode === 'edit' ? 'Edit ' + selected?.kind : 'Add ' + mode
  const idle = !mode && !drawing && !busy
  const canPlace = creating || comment && !selected

  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ w: entry.contentRect.width, h: entry.contentRect.height - 60 })
    })
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [])

  function focus(id: string) {
    select(id)
    const item = byId.get(id)
    setManual(item ? fitCamera([clippedBounds(item, byId) ?? worldBounds(item, byId)], size.w, size.h) : undefined)
  }

  function begin(next?: Mode) {
    gestures.cancel()
    draw(undefined)
    setHand(false)
    setError('')
    compose(next)
    setAttempt(requestId())
    setBody(next === 'edit' ? selected?.text ?? '' : '')
    place(undefined)
    if (next === 'note' || next === 'text') select('')
  }

  async function write(name: 'edit_canvas' | 'comment_canvas', args: Data, id: string) {
    const allowed = name === 'edit_canvas' ? edit : tools && board.comment
    if (writing.current || !allowed) return
    writing.current = true
    setBusy(true)
    setError('')
    try {
      const result = await call(name, { canvas_id, version: board.version, ...args })
      if (result.canvas_id !== canvas_id || typeof result.version !== 'number' ||
        !Number.isSafeInteger(result.version) || result.version < board.version) throw new Error('Unexpected canvas response.')
      saved(result, { camera, selection: str(result.thread_id) || id })
    } catch (reason) {
      writing.current = false
      preview(undefined)
      setBusy(false)
      setError(failure(reason) || 'Canvas request failed.')
    }
  }

  function put(object: CanvasObject) {
    if (writing.current || !edit || !canChange(object)) return
    draw(undefined)
    preview(object)
    void write('edit_canvas', { put: [object] }, object.id)
  }

  function move(object: CanvasObject) {
    put(reparentMoved([object], byId)[0]!)
  }

  async function recover() {
    if (!selected || checking) return
    setChecking(true)
    try {
      await checkLatest(selected)
      setError('')
    } catch (reason) {
      setError(failure(reason) || 'Canvas request failed.')
    } finally {
      setChecking(false)
    }
  }

  const needsCheck = mode === 'edit' && !!error
  function submit() {
    if (needsCheck || checking) return
    const text = body.trim()
    if (!text || oversize) return
    if (comment) {
      const target = !selected ? placement : selected.kind === 'thread' ? { thread_id: selected.id } :
        { anchor: selected.id, x: selected.w / 2, y: selected.h / 2 }
      void write('comment_canvas', { ...target, body: text, attempt }, attempt)
    } else if (mode === 'edit' && editable) put({ ...selected, text })
    else if (creating) {
      const h = mode === 'text' ? 80 : 160
      put({ kind: mode, id: attempt, text, x: Math.round(placement.x - 100), y: Math.round(placement.y - h / 2), w: 200, h })
    }
  }

  const gestures = useCanvasGestures({
    camera, pan: setManual, drawing, preview,
    commit: (object, action) => action === 'move' ? move(object) : put(object),
    target: id => {
      const item = byId.get(id)
      return idle && edit && !hand && item && canChange(item) ? item : undefined
    },
    place: canPlace ? p => { place(p); setAttempt(requestId()) } : undefined,
  })

  return <section className="mc-board" aria-label="Canvas" aria-busy={busy || checking}
    onKeyDown={e => {
      if (e.key === 'Escape' && !busy && !checking) {
        if (!mode && !drawing && !draft) select('')
        begin()
      }
    }}>
    <div className="mc-view" data-edit={edit || undefined}>
      <div ref={stage} className="mc-stage" tabIndex={0} aria-label={edit ? 'Arrow keys pan. Shift and arrow keys move a selected object.' : 'Drag or use arrow keys to pan'}
        data-draw={drawing || canPlace || undefined} data-hand={hand || undefined}
        style={{ backgroundColor: board.background, backgroundPosition: `${-camera.x * camera.zoom}px ${-camera.y * camera.zoom}px` }}
        onKeyDown={e => {
          if (!idle) return
          if (e.key === 'Delete' && removable && !draft) begin('delete')
          if (!['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft'].includes(e.key)) return
          e.preventDefault()
          if (editable && e.shiftKey && !hand && !draft) {
            move({ ...selected, x: selected.x + (e.key === 'ArrowLeft' ? -10 : e.key === 'ArrowRight' ? 10 : 0),
              y: selected.y + (e.key === 'ArrowUp' ? -10 : e.key === 'ArrowDown' ? 10 : 0) })
            return
          }
          const step = 40 / camera.zoom
          setManual({ ...camera, x: camera.x + (e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0),
            y: camera.y + (e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0) })
        }}
        {...gestures.handlers}
        onClickCapture={e => {
          if (!idle || (e.detail && gestures.suppress.current)) e.stopPropagation()
          else if (e.target === e.currentTarget) select('')
        }}
        onDoubleClick={e => {
          if (idle && !hand && editable && selected.kind !== 'draw' && e.target instanceof Element &&
            e.target.closest('button')?.dataset.id === selection) begin('edit')
        }}>
        {!objects.length && !drawing && !mode && <div className="mc-status"><PanelsTopLeft />This canvas is empty.</div>}
        <div className="mc-world" style={{
          transform: `scale(${camera.zoom}) translate(${-camera.x}px, ${-camera.y}px)`,
          '--inverse': 1 / camera.zoom,
        } as CSSProperties}>
          <Contents objects={objects} byId={byId} selection={selection} select={select} />
          {resize && idle && box && !hand && <button className="mc-resize" data-resize data-id={selection}
            aria-label="Resize object" title="Drag or use arrow keys to resize" style={{ left: box.x + box.w, top: box.y + box.h }}
            onKeyDown={e => {
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return
              e.stopPropagation()
              e.preventDefault()
              put(resizeObject(selected, e.key === 'ArrowRight' ? 10 : e.key === 'ArrowLeft' ? -10 : 0,
                e.key === 'ArrowDown' ? 10 : e.key === 'ArrowUp' ? -10 : 0))
            }}><MoveDiagonal2 /></button>}
          {comment && !selected && <MessageCircle className="mc-pin" style={{ left: placement.x, top: placement.y }} />}
          {creating && <div className="mc-placement" data-kind={mode}
            style={{ left: placement.x, top: placement.y }}>
            {body || title}</div>}
        </div>
      </div>
      {edit && !mode && !busy && <div className="mc-dock mc-tools" role="group" aria-label="Canvas tools">
        <button aria-label="Pan" title="Pan" aria-pressed={hand} onClick={() => { begin(); setHand(!hand) }}><Hand /></button>
        <button aria-label="Add note" title="Add note" onClick={() => begin('note')}><StickyNote /></button>
        <button aria-label="Add text" title="Add text" onClick={() => begin('text')}><Type /></button>
        {drawingTools.map(([kind, name, Icon]) => <button key={kind} aria-label={name} title={name}
          aria-pressed={drawing === kind} onClick={() => { begin(); select(''); if (drawing !== kind) draw(kind) }}><Icon /></button>)}
      </div>}
      <div className="mc-dock mc-zoom">
        <button aria-label="Zoom out" title="Zoom out" onClick={() => setManual(zoomAt(camera, .8, point))}><Minus /></button>
        <button aria-label="Actual size" title="Actual size" onClick={() => setManual(zoomAt(camera, 1 / camera.zoom, point))}>{formatZoom(camera.zoom)}</button>
        <button aria-label="Zoom in" title="Zoom in" onClick={() => setManual(zoomAt(camera, 1.25, point))}><Plus /></button>
        <button aria-label="Fit canvas" title="Fit canvas" onClick={() => setManual(undefined)}><Maximize /></button>
      </div>
    </div>
    {busy ? <div className="mc-controls" role="status">Saving…</div> : drawing ?
      <div className="mc-controls"><span role="status">{drawing === 'draw' ? 'Drag to draw.' : 'Tap to place or drag to size.'}</span>
        <button onClick={() => begin()}>Cancel</button></div> :
      mode === 'delete' ? <div className="mc-controls">
        Delete this {selected?.kind}?
        <button className="primary" disabled={!removable} onClick={() => write('edit_canvas', { remove: [selection] }, '')}>Delete</button>
        <button onClick={() => begin()}>Cancel</button>
      </div> : mode ? <div className="mc-compose">
        <textarea autoFocus rows={2} maxLength={limit} aria-label={title} placeholder={title}
          value={body} onKeyDown={e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') submit() }}
          onChange={e => { setBody(e.target.value); if (error && !needsCheck) { setAttempt(requestId()); setError('') } }} />
        <button type="button" className="primary" onClick={submit} disabled={!body.trim() || oversize || needsCheck || checking}>
          {comment ? 'Post as agent' : 'Save'}</button>
        <button type="button" aria-label="Cancel" disabled={checking} onClick={() => begin()}><X /></button>
        {needsCheck && <button type="button" onClick={recover} disabled={checking}>
          <RefreshCw /> Check latest</button>}
        {oversize ? <span role="alert">Shorten the text to {limit} bytes.</span> :
          canPlace && <small>Tap the canvas to position your {mode}.</small>}
      </div> : <div className="mc-controls">
        <select aria-label="Canvas objects" value={selection} onChange={e => focus(e.target.value)}>
          <option value="">{objects.length} {objects.length === 1 ? 'object' : 'objects'}</option>
          {objects.map(item => <option key={item.id} value={item.id}>{label(item).slice(0, 80)}</option>)}
        </select>
        {tools && selected?.kind === 'artifact' && selected.review &&
          <button className="primary" onClick={() => openReview(selected.review!)}>Open review <ArrowRight /></button>}
        {tools && selected?.kind === 'canvas' && selected.board &&
          <button className="primary" onClick={() => openCanvas(selected.board!)}>Open canvas <ArrowRight /></button>}
        {tools && board.comment && <button aria-label={selected?.kind === 'thread' ? 'Reply' : 'Comment'} title="Comment"
          onClick={() => begin('comment')}><MessageCircle /></button>}
        {editable && <>
          {selected.kind !== 'draw' && <button aria-label={'Edit ' + selected.kind} title="Edit text"
            onClick={() => begin('edit')}><Pencil /></button>}
          {!selected.frame && !selected.anchor && <button aria-label="Duplicate" title="Duplicate"
            onClick={() => put({ ...selected, id: requestId(), x: selected.x + 24, y: selected.y + 24 })}><Copy /></button>}
          {removable && <button aria-label="Delete object" title="Delete object" onClick={() => begin('delete')}><Trash2 /></button>}
        </>}
        {tools && <button aria-label="Reload canvas" title="Reload canvas" onClick={reload}><RefreshCw /></button>}
      </div>}
    {error && <p role="alert">{error}</p>}
    {selected && box && idle && <div className="mc-detail">
      {editable && <div className="mc-palette" role="group" aria-label="Object color">
        {palette.map(([name, light, dark]) => {
          const note = selected.kind === 'note'
          return <button key={name} title={name} aria-label={name} style={{ '--swatch': note ? light : dark } as CSSProperties}
            onClick={() => put(note ? { ...selected, style: { ...selected.style, background: light } } :
              selected.kind === 'text' ? { ...selected, style: { ...selected.style, text_color: dark } } :
              { ...selected, color: dark })} />
        })}
      </div>}
      <small>{selected.kind} · {Math.round(box.w)} × {Math.round(box.h)} · x {Math.round(box.x)}, y {Math.round(box.y)}
        {selected.locked && ' · Locked'}{selected.resolved && ' · Resolved'}{selected.revision && ' · ' + selected.revision.slice(0, 10)}</small>
      {selected.text && <div dir="auto">{selected.text}</div>}
      {selected.messages?.map((message, i) => <div key={i}>
        <strong>{message.name}</strong> {message.deleted ? 'Deleted comment' : message.text}
      </div>)}
    </div>}
  </section>
}

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Download, FileUp, Image, Library, Plus, Search, Trash2, X } from 'lucide-react'
import type { DragEvent } from 'react'
import type { Session } from '../access/hosted-api'
import { buttonClass } from '../ui/review-controls'
import { requestId } from '../request-id'
import { chartObjects, parseChart } from './charts'
import type { ChartType } from './charts'
import { convertMermaid, exportDrawing, importDrawing, parseDrawing, readDrawingFile, readLibrary, writeLibrary } from './interchange'
import type { DrawingAsset, DrawingLibrary } from './interchange'
import { drawingImage, exportable, exportBounds } from './drawing-export'
import { readDrawingAsset, uploadDrawingAsset } from './image-assets'
import type { CanvasObject, Point } from './model'
import './transfer.css'

type Mode = 'import' | 'export' | 'library' | 'mermaid' | 'chart' | 'embed'
type Props = { board: string, title: string, session?: Session, objects: Map<string, CanvasObject>, selection: string[], canEdit: boolean, position: () => Point,
  insert: (items: CanvasObject[]) => void, close?: () => void }

function filename(value: string) { return value.trim().replace(/[\\/:*?"<>|\x00-\x1f]/g, '-') || 'Drawing' }
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url; anchor.download = name; anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}
function jsonBlob(data: unknown, type = 'application/json') { return new Blob([JSON.stringify(data, null, 2)], { type }) }
function selectedObjects(objects: Map<string, CanvasObject>, selection: string[]) {
  const ids = new Set(selection)
  let previous = -1
  while (previous !== ids.size) {
    previous = ids.size
    for (const object of objects.values()) {
      if (object.frame && ids.has(object.frame) || object.anchor && ids.has(object.anchor) || object.from && object.to && ids.has(object.from) && ids.has(object.to)) ids.add(object.id)
    }
  }
  return [...objects.values()].filter(object => ids.has(object.id))
}
const libraryDrag = 'application/x-scena-library-item'

function LibraryThumb({ item }: { item: DrawingLibrary }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let active = true, url = ''
    const images = new Map<string, DrawingAsset>()
    void importDrawing(item, { x: 0, y: 0 }, async asset => { const key = requestId(); images.set(key, asset); return key }).then(async result => {
      const map = new Map(result.objects.map(object => [object.id, object]))
      const svg = await drawingImage(result.objects, map, async digest => images.get(digest)!, { background: false, dark: false, padding: 4, scale: .25 }, 'svg')
      if (active) { url = URL.createObjectURL(svg); setSrc(url) }
    }).catch(() => undefined)
    return () => { active = false; if (url) URL.revokeObjectURL(url) }
  }, [item])
  return <span className="canvas-library-thumb">{src ? <img src={src} alt=""/> : <Library aria-hidden="true"/>}</span>
}

function getLibrary(key: string) {
  try { return readLibrary(JSON.parse(localStorage.getItem(key) ?? 'null')) } catch { return [] }
}

export function useCanvasTransfer(props: Props) {
  const [mode, setMode] = useState<Mode>()
  const [source, setSource] = useState('')
  const [incoming, setIncoming] = useState<unknown>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLElement | undefined>(undefined)
  const libraryKey = 'scena.canvas.library.' + (props.session?.user.id ?? 'local')
  const [library, setLibrary] = useState(() => getLibrary(libraryKey))
  const [search, setSearch] = useState('')
  const [libraryName, setLibraryName] = useState('')
  const [pinned, setPinned] = useState(false)
  const [resetLibrary, setResetLibrary] = useState(false)
  const [librarySelection, setLibrarySelection] = useState<string[]>([])
  const [chartType, setChartType] = useState<ChartType>('bar')
  const [transpose, setTranspose] = useState(false)
  const [elbow, setElbow] = useState(true)
  const [format, setFormat] = useState<'excalidraw' | 'png' | 'svg'>('excalidraw')
  const [scope, setScope] = useState<'all' | 'selection'>('all')
  const [name, setName] = useState(props.title)
  const [background, setBackground] = useState(true)
  const [dark, setDark] = useState(false)
  const [embedded, setEmbedded] = useState(false)
  const [scale, setScale] = useState(1)
  const [padding, setPadding] = useState(20)
  const [preview, setPreview] = useState<CanvasObject[]>()
  const [previewSvg, setPreviewSvg] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const eligible = useRef(props.canEdit)
  eligible.current = props.canEdit
  const current = useRef(props)
  current.current = props
  const activeBoard = useRef(props.board)
  activeBoard.current = props.board
  useEffect(() => setLibrary(getLibrary(libraryKey)), [libraryKey])
  useLayoutEffect(() => {
    if (!mode) return
    const node = dialog.current
    if (mode === 'library') node?.show(); else node?.showModal()
    return () => {
      if (node?.open) node.close()
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true })
    }
  }, [mode])

  function open(next: Mode, element?: HTMLElement, value = '') {
    if (next !== 'export' && !props.canEdit) return
    opener.current = element ?? (document.activeElement instanceof HTMLElement ? document.activeElement : undefined)
    setMode(next); setError(''); setNotice(''); setPreview(undefined); setPreviewSvg(''); setIncoming(undefined)
    setSource(value || (next === 'mermaid' ? 'flowchart LR\n  A[Idea] --> B{Review?}\n  B -->|Yes| C[Build]\n  B -->|No| A' : next === 'chart' ? 'Month\tActual\tTarget\nJan\t18\t20\nFeb\t24\t22\nMar\t30\t25' : ''))
    if (next === 'export') { setScope(props.selection.length ? 'selection' : 'all'); setName(props.title) }
    if (next === 'library') { setLibrarySelection([]); setLibraryName(''); setSearch('') }
  }
  function close() { if (!pending) { setMode(undefined); setError(''); props.close?.() } }
  async function run(callback: () => Promise<void>) {
    if (pending) return
    setPending(true); setError('')
    try { await callback() } catch (failure) { setError(failure instanceof Error ? failure.message : 'The operation failed.') }
    finally { setPending(false) }
  }
  const upload = (asset: Parameters<typeof uploadDrawingAsset>[2]) => uploadDrawingAsset(props.board, props.session, asset)
  const assets = (digest: string) => readDrawingAsset(props.board, digest)
  function insert(items: CanvasObject[], skipped = 0, keepLibrary = false) {
    if (!eligible.current || activeBoard.current !== props.board) throw Error('Editing access changed. Reopen this canvas and try again.')
    if (!items.length) throw Error('This file has no supported drawing elements.')
    const count = current.current.objects.size + items.length
    if (count > 512) throw Error(`This canvas would contain ${count} objects. The current limit is 512.`)
    const bytes = new TextEncoder().encode(JSON.stringify([...current.current.objects.values(), ...items])).length
    if (bytes > 2 * 1024 * 1024) throw Error('This drawing exceeds the canvas content limit.')
    current.current.insert(items)
    setNotice(`${items.length} element${items.length === 1 ? '' : 's'} added${skipped ? ` · ${skipped} unsupported` : ''}.`)
    if (!keepLibrary) setMode(undefined)
  }
  async function chooseFile(file: File) {
    const raw = await readDrawingFile(file)
    if (!raw) return false
    parseDrawing(raw)
    open('import')
    setIncoming(raw)
    setNotice(file.name)
    return true
  }
  function paste(text: string) {
    if (!props.canEdit || mode || !text.trim()) return false
    if (/^\s*\{/.test(text)) {
      try {
        const raw = JSON.parse(text)
        if (raw?.type === 'excalidraw' || raw?.type === 'excalidraw/clipboard') {
          parseDrawing(raw); open('import'); setIncoming(raw); return true
        }
      } catch { /* Keep arbitrary pasted JSON as text. */ }
    }
    if (/^\s*(?:---[\s\S]*?---\s*)?(?:graph|flowchart|sequenceDiagram|classDiagram|erDiagram|stateDiagram|gantt|quadrantChart|timeline|pie|journey|mindmap|gitGraph)\b/i.test(text)) { open('mermaid', undefined, text); return true }
    if (text.includes('\n')) {
      try { parseChart(text); open('chart', undefined, text); return true } catch { /* Keep malformed tabular input as text. */ }
    }
    return false
  }
  async function importCurrent() {
    const raw = incoming ?? JSON.parse(source)
    const result = await importDrawing(raw, props.position(), upload)
    insert(result.objects, result.skipped)
  }
  async function generate() {
    setPreview(undefined); setPreviewSvg('')
    const items = mode === 'chart' ? chartObjects(parseChart(source, transpose), chartType, props.position()) : (await convertMermaid(source, props.position(), upload, elbow)).objects
    if (!items.length) throw Error('The source did not produce drawing elements.')
    setPreview(items)
    const map = new Map(items.map(item => [item.id, item]))
    // Imported assets may be pending on the board. Preview vectors locally;
    // final images load only after an authorized object references their bytes.
    if (items.every(item => item.kind !== 'image')) {
      try {
        const image = await drawingImage(items, map, assets, { background: true, dark: false, padding: 12, scale: .5 }, 'svg')
        setPreviewSvg(await image.text())
      } catch { /* Object count remains available if preview cannot render. */ }
    }
  }
  function saveLibrary(next: DrawingLibrary[]) {
    try { localStorage.setItem(libraryKey, JSON.stringify(writeLibrary(next))) }
    catch { throw Error('The browser library storage is full.') }
    setLibrary(next)
  }
  async function addLibrary() {
    const items = selectedObjects(props.objects, props.selection)
    const drawing = await exportDrawing(items, assets, '#ffffff', props.objects)
    if (!drawing.elements.length) throw Error('Select drawing elements first.')
    saveLibrary([...library, { id: requestId(), name: libraryName.trim() || 'Untitled item', elements: drawing.elements, files: drawing.files }])
    setLibraryName('')
  }
  async function insertLibrary(ids: string[], position?: Point) {
    const items = library.filter(item => ids.includes(item.id))
    const result: CanvasObject[] = []
    let skipped = 0
    for (const [index, item] of items.entries()) {
      const at = position ?? props.position()
      const drawing = await importDrawing(item, { x: at.x + index * 40, y: at.y + index * 40 }, upload)
      result.push(...drawing.objects); skipped += drawing.skipped
    }
    insert(result, skipped, pinned)
  }
  function dropLibrary(event: DragEvent, position: Point) {
    const id = event.dataTransfer.getData(libraryDrag)
    if (!id || !props.canEdit || !library.some(item => item.id === id)) return false
    event.preventDefault(); void run(() => insertLibrary([id], position)); return true
  }
  const selection = selectedObjects(props.objects, props.selection)
  const targets = scope === 'selection' ? selection : [...props.objects.values()]
  const drawingTargets = exportable(targets)
  const omitted = targets.filter(item => item.kind !== 'thread').length - drawingTargets.length
  let dimensions: string | undefined
  if (mode === 'export' && format !== 'excalidraw') {
    try {
      const bounds = exportBounds(drawingTargets, props.objects, padding)
      dimensions = `${Math.ceil(bounds.w * scale)} × ${Math.ceil(bounds.h * scale)} px`
    } catch { /* Empty selection is reported on export. */ }
  }
  async function exportFile(copy = false) {
    if (!drawingTargets.length) throw Error('There are no drawing elements to export.')
    const scene = format === 'excalidraw' || embedded ? await exportDrawing(drawingTargets, assets, dark ? '#211e1b' : '#ffffff', props.objects) : undefined
    const blob = format === 'excalidraw' ? jsonBlob(scene, 'application/vnd.excalidraw+json') : await drawingImage(drawingTargets, props.objects, assets, { background, dark, padding, scale, scene }, format)
    if (!copy) download(blob, filename(name) + '.' + format)
    else if (format === 'png') await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    else await navigator.clipboard.writeText(await blob.text())
    setNotice(copy ? 'Copied to clipboard.' : 'Drawing exported.')
  }
  function addEmbed() {
    let parsed: URL
    try { parsed = new URL(source.trim()) } catch { throw Error('Enter a valid HTTPS web address.') }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw Error('Enter a valid HTTPS web address.')
    const at = props.position()
    const item = { id: requestId(), kind: 'embed', link: parsed.href, text: parsed.hostname, x: at.x - 220, y: at.y - 140, w: 440, h: 280 }
    insert([item as CanvasObject])
  }
  const heading = mode === 'import' ? 'Import drawing' : mode === 'export' ? 'Export drawing' : mode === 'library' ? 'Drawing library' : mode === 'mermaid' ? 'Mermaid diagram' : mode === 'chart' ? 'Data chart' : 'Web embed'
  const panel = mode && <dialog ref={dialog} className={"canvas-transfer" + (mode === "library" ? " canvas-library-panel" : "")} data-ui aria-label={heading} onCancel={event => { event.preventDefault(); close() }}>
    <header><h2>{heading}</h2><button className={buttonClass} aria-label="Close" disabled={pending} onClick={close}><X /></button></header>
    <div className="canvas-transfer-body">
      {mode === 'import' && <>
        <p>Insert editable elements from an Excalidraw scene or an image containing a drawing.</p>
        <button type="button" className="canvas-transfer-action" onClick={() => input.current?.click()}><FileUp/> Choose drawing file</button>
        <input ref={input} type="file" hidden accept=".excalidraw,.json,.png,.svg" aria-label="Choose drawing file" onChange={event => {
          const file = event.target.files?.[0]; event.target.value = ''
          if (file) void run(async () => { if (!await chooseFile(file)) throw Error('This image contains no editable drawing.') })
        }} />
        {!incoming && <label>Drawing JSON<textarea value={source} placeholder="Paste an Excalidraw scene" onChange={event => setSource(event.target.value)} spellCheck={false} /></label>}
        {incoming !== undefined && <p className="canvas-transfer-summary">{parseDrawing(incoming).elements.length} elements ready to import.</p>}
        <button className="canvas-transfer-primary" disabled={pending || (!incoming && !source.trim())} onClick={() => void run(importCurrent)}>Insert drawing</button>
      </>}
      {mode === 'export' && <>
        <label>Filename<input value={name} onChange={event => setName(event.target.value)} /></label>
        <div className="canvas-transfer-row"><label>Format<select value={format} onChange={event => setFormat(event.target.value as typeof format)}><option value="excalidraw">Excalidraw JSON</option><option value="png">PNG image</option><option value="svg">SVG vector</option></select></label>
        <label>Area<select value={scope} onChange={event => setScope(event.target.value as typeof scope)}><option value="all">Entire drawing</option><option value="selection" disabled={!props.selection.length}>Selection</option></select></label></div>
        {format !== 'excalidraw' && <><div className="canvas-transfer-row"><label>Scale<select value={scale} onChange={event => setScale(Number(event.target.value))}>{[.5, 1, 2, 3, 4].map(item => <option key={item} value={item}>{item}×</option>)}</select></label><label>Padding<input type="number" min="0" max="200" value={padding} onChange={event => setPadding(Math.max(0, Math.min(200, Number(event.target.value))))}/></label></div>
        <label className="canvas-transfer-check"><input type="checkbox" checked={background} onChange={event => setBackground(event.target.checked)}/> Background</label>
        <label className="canvas-transfer-check"><input type="checkbox" checked={dark} onChange={event => setDark(event.target.checked)}/> Dark appearance</label>
        <label className="canvas-transfer-check"><input type="checkbox" checked={embedded} onChange={event => setEmbedded(event.target.checked)}/> Embed editable drawing data</label>
        {dimensions && <p className="canvas-transfer-summary">{dimensions}</p>}</>}
        {!!omitted && <p className="canvas-transfer-summary">{omitted} HTML artifact or nested canvas card{omitted === 1 ? '' : 's'} will be omitted. Use Scena capture for those previews.</p>}
        <div className="canvas-transfer-row"><button className="canvas-transfer-primary" disabled={pending || !drawingTargets.length} onClick={() => void run(() => exportFile())}><Download/> Download</button><button className="canvas-transfer-action" disabled={pending || !drawingTargets.length} onClick={() => void run(() => exportFile(true))}>Copy {format === 'png' ? 'image' : 'source'}</button></div>
      </>}
      {mode === 'library' && <>
        <div className="canvas-transfer-row"><button className="canvas-transfer-action" onClick={() => input.current?.click()}><FileUp/> Import</button><button className="canvas-transfer-action" disabled={!library.length} onClick={() => download(jsonBlob(writeLibrary(library)), 'drawing.excalidrawlib')}><Download/> Export</button></div>
        <input ref={input} type="file" hidden accept=".excalidrawlib,.json" aria-label="Choose library file" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void run(async () => saveLibrary([...library, ...readLibrary(JSON.parse(await file.text()))])) }} />
        {props.selection.length > 0 && <div className="canvas-transfer-row"><label>Item name<input placeholder="Reusable element" value={libraryName} onChange={event => setLibraryName(event.target.value)}/></label><button className="canvas-transfer-action" disabled={pending} onClick={() => void run(addLibrary)}><Plus/> Add selection</button></div>}
        <label className="canvas-transfer-check"><input type="checkbox" checked={pinned} onChange={event => setPinned(event.target.checked)}/> Keep library open</label>
        <label className="canvas-transfer-search"><Search/><input aria-label="Search library" placeholder="Search library" value={search} onChange={event => setSearch(event.target.value)}/></label>
        {!library.length && <p className="canvas-transfer-summary"><Library/> Add a selection or import a library to reuse drawing elements.</p>}
        <ul className="canvas-library-list">{library.filter(item => item.name.toLowerCase().includes(search.toLowerCase())).map(item => <li key={item.id}>
          <input type="checkbox" aria-label={`Select ${item.name}`} checked={librarySelection.includes(item.id)} onChange={() => setLibrarySelection(ids => ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])}/>
          <button draggable={!pending} onDragStart={event => { event.dataTransfer.setData(libraryDrag, item.id); event.dataTransfer.effectAllowed = 'copy' }} onClick={() => void run(() => insertLibrary([item.id]))} disabled={pending}><LibraryThumb item={item}/><span><strong>{item.name}</strong><small>{item.elements.length} elements</small></span></button>
          <button className={buttonClass} title="Remove item" aria-label={`Remove ${item.name}`} onClick={() => void run(async () => saveLibrary(library.filter(entry => entry.id !== item.id)))}><Trash2/></button>
        </li>)}</ul>
        {librarySelection.length > 0 && <button className="canvas-transfer-primary" disabled={pending} onClick={() => void run(() => insertLibrary(librarySelection))}>Insert selected items</button>}
        {!!library.length && (resetLibrary ? <div className="canvas-transfer-row"><button className="canvas-transfer-action" onClick={() => { void run(async () => saveLibrary([])); setResetLibrary(false) }}>Clear all items</button><button className="canvas-transfer-action" onClick={() => setResetLibrary(false)}>Cancel</button></div> : <button className="canvas-transfer-action" onClick={() => setResetLibrary(true)}>Reset library</button>)}
        <a href="https://libraries.excalidraw.com/" target="_blank" rel="noopener noreferrer">Browse public Excalidraw libraries</a>
      </>}
      {(mode === 'chart' || mode === 'mermaid') && <>
        {mode === 'chart' && <><div className="canvas-transfer-row"><label>Chart style<select value={chartType} onChange={event => { setChartType(event.target.value as ChartType); setPreview(undefined); setPreviewSvg('') }}><option value="bar">Bar</option><option value="line">Line</option><option value="radar">Radar</option></select></label><label className="canvas-transfer-check"><input type="checkbox" checked={transpose} onChange={event => { setTranspose(event.target.checked); setPreview(undefined); setPreviewSvg('') }}/> Swap rows and columns</label></div></>}
        {mode === 'mermaid' && <label className="canvas-transfer-check"><input type="checkbox" checked={elbow} onChange={event => { setElbow(event.target.checked); setPreview(undefined); setPreviewSvg('') }}/> Orthogonal arrows</label>}
        <label>{mode === 'chart' ? 'Spreadsheet data' : 'Mermaid source'}<textarea className="canvas-source" value={source} spellCheck={false} onChange={event => { setSource(event.target.value); setPreview(undefined); setPreviewSvg('') }}/></label>
        {previewSvg && <div className="canvas-transfer-preview" dangerouslySetInnerHTML={{ __html: previewSvg }} />}
        {preview && <p className="canvas-transfer-summary">{preview.length} {preview.some(item => item.kind === 'image') ? 'elements including image-based diagrams' : 'editable elements'}</p>}
        <div className="canvas-transfer-row"><button className="canvas-transfer-action" disabled={pending} onClick={() => void run(generate)}><Image/> Preview</button><button className="canvas-transfer-primary" disabled={pending || !preview} onClick={() => void run(async () => { if (preview) insert(preview) })}>Insert {mode === 'chart' ? 'chart' : 'diagram'}</button></div>
      </>}
      {mode === 'embed' && <><label>Web address<input type="url" placeholder="https://…" value={source} onChange={event => setSource(event.target.value)}/></label><p>Supported providers open on the canvas when activated. Other links open in a new tab.</p><button className="canvas-transfer-primary" disabled={pending || !source.trim()} onClick={() => void run(async () => addEmbed())}>Insert embed</button></>}
      {pending && <p role="status">Working…</p>}{notice && <p role="status">{notice}</p>}{error && <p role="alert" className="canvas-transfer-error">{error}</p>}
    </div>
  </dialog>
  return { open, paste, chooseFile, dropLibrary, libraryDrag, panel, pending, notice: !mode && notice, clearNotice: () => setNotice('') }
}

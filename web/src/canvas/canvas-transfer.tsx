import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Download, FileUp, Image, Library, Plus, Trash2, X } from 'lucide-react'
import type { DragEvent } from 'react'
import type { Session } from '../access/hosted-api'
import { buttonClass, fieldClass, PanelSearch, ReviewSelect } from '../ui/review-controls'
import { requestId } from '../request-id'
import { chartObjects, parseChart } from './charts'
import type { ChartType } from './charts'
import { convertMermaid, exportDrawing, stageDrawing, parseDrawing, readDrawingFile, readLibrary, validateDrawing, writeLibrary } from './interchange'
import type { DrawingAsset, DrawingLibrary, StagedDrawing } from './interchange'
import { drawingImage, exportable, exportBounds } from './drawing-export'
import { imageData, normalizeImage, readDrawingAsset } from './image-assets'
import { activeFile, authorizeDrawingHandle, openDrawingHandle, rememberFile, restoreFile, saveDrawingHandle, supportsFileOpen, supportsFileSave, writeDrawingHandle, type DrawingHandle } from './drawing-files'
import { createImportedBoard, materializeDrawing } from './import-board'
import { worldBounds } from './geometry'
import { clipboardMaxPixels } from './tiled-png'
import { portableLink } from './portable-link'
import { shared, local } from './share'
import { homeHeaders } from '../local-access'
import type { CanvasObject, Point, Board } from './model'
import './transfer.css'

type Mode = 'import' | 'export' | 'library' | 'mermaid' | 'chart' | 'embed' | 'text'
type Props = { board: string, title: string, session?: Session, objects: Map<string, CanvasObject>, selection: string[], canEdit: boolean, position: () => Point,
  background?: string, organization?: string, saving: boolean, themeBackground: string,
  insert: (items: CanvasObject[], background?: string) => void, newBoard: (board: Board) => void, close?: () => void }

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
    void Promise.resolve().then(() => stageDrawing(item, { x: 0, y: 0 })).then(async result => {
      for (const [id, asset] of result.assets) images.set(id, asset)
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

const exportPreferenceKey = 'scena.canvas.export-preferences'
function exportPreferences(themeBackground: string) {
  const defaults = { format: 'excalidraw' as 'excalidraw' | 'png' | 'svg', background: true, dark: themeBackground === '#211e1b', embedded: false, watermark: false, scale: 1, padding: 20 }
  try {
    const saved = JSON.parse(localStorage.getItem(exportPreferenceKey) ?? '{}')
    if (['excalidraw', 'png', 'svg'].includes(saved.format)) defaults.format = saved.format
    for (const key of ['background', 'dark', 'embedded', 'watermark'] as const) if (typeof saved[key] === 'boolean') defaults[key] = saved[key]
    if ([.5, 1, 2, 3, 4].includes(saved.scale)) defaults.scale = saved.scale
    if (Number.isFinite(saved.padding) && saved.padding >= 0 && saved.padding <= 200) defaults.padding = saved.padding
  } catch { /* Apply the defaults when browser storage is unavailable. */ }
  return defaults
}

export function useCanvasTransfer(props: Props) {
  const [mode, setMode] = useState<Mode>()
  const [source, setSource] = useState('')
  const [incoming, setIncoming] = useState<unknown>()
  const [incomingFile, setIncomingFile] = useState<{ name: string, handle?: DrawingHandle }>()
  const [destination, setDestination] = useState<'insert' | 'new'>('insert')
  const [importBackground, setImportBackground] = useState(false)
  const [newTitle, setNewTitle] = useState('Drawing')
  const user = props.session?.user.id
  const [file, setFile] = useState(() => activeFile(props.board, user))
  useEffect(() => {
    if (!props.canEdit) return
    let active = true
    void restoreFile(props.board, user).then(remembered => { if (active && remembered) setFile(remembered) })
    return () => { active = false }
  }, [props.board, user, props.canEdit])
  const [splitText, setSplitText] = useState(false)
  const [progress, setProgress] = useState<number>()
  const [backgroundJob, setBackgroundJob] = useState(false)
  const [backgroundEligible, setBackgroundEligible] = useState(false)
  const exportController = useRef<AbortController>(undefined)
  const [savedExport] = useState(() => exportPreferences(props.themeBackground))
  const [watermark, setWatermark] = useState(savedExport.watermark)
  const [exportPreview, setExportPreview] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const opener = useRef<HTMLElement | undefined>(undefined)
  const libraryKey = 'scena.canvas.library.' + (props.session?.user.id ?? 'local')
  const [library, setLibrary] = useState(() => getLibrary(libraryKey))
  const [search, setSearch] = useState('')
  const [libraryName, setLibraryName] = useState('')
  const [pinned, setPinned] = useState(() => { try { return localStorage.getItem(libraryKey + '.pinned') === 'true' } catch { return false } })
  const [libraryImport, setLibraryImport] = useState<DrawingLibrary[]>()
  const [libraryImportSelection, setLibraryImportSelection] = useState<string[]>([])
  const [sharingLibrary, setSharingLibrary] = useState(false)
  const restoredPin = useRef(false)
  const [resetLibrary, setResetLibrary] = useState(false)
  const [librarySelection, setLibrarySelection] = useState<string[]>([])
  const [chartType, setChartType] = useState<ChartType>('bar')
  const [transpose, setTranspose] = useState(false)
  const [elbow, setElbow] = useState(true)
  const [format, setFormat] = useState(savedExport.format)
  const [scope, setScope] = useState<'all' | 'selection' | 'frame'>('all')
  const [frameId, setFrameId] = useState('')
  const [name, setName] = useState(props.title)
  const [background, setBackground] = useState(savedExport.background)
  const [dark, setDark] = useState(savedExport.dark)
  const [embedded, setEmbedded] = useState(savedExport.embedded)
  const [scale, setScale] = useState(savedExport.scale)
  const [padding, setPadding] = useState(savedExport.padding)
  const [preview, setPreview] = useState<StagedDrawing>()
  const [previewSvg, setPreviewSvg] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const eligible = useRef(props.canEdit)
  eligible.current = props.canEdit
  const current = useRef(props)
  current.current = props
  const activeBoard = useRef(props.board)
  activeBoard.current = props.board
  useEffect(() => {
    try { localStorage.setItem(exportPreferenceKey, JSON.stringify({ format, background, dark, embedded, watermark, scale, padding })) } catch { /* Keep the settings in this session. */ }
  }, [format, background, dark, embedded, watermark, scale, padding])
  useEffect(() => setLibrary(getLibrary(libraryKey)), [libraryKey])
  useEffect(() => { try { localStorage.setItem(libraryKey + '.pinned', String(pinned)) } catch { /* Storage may be unavailable. */ } }, [libraryKey, pinned])
  useEffect(() => () => exportController.current?.abort(), [])
  useEffect(() => {
    if (!props.canEdit || restoredPin.current) return
    restoredPin.current = true
    if (pinned) setMode('library')
  }, [props.canEdit, pinned])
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
    if (pending && backgroundJob) { setBackgroundJob(false); setMode('export'); return }
    if (pending) return
    setBackgroundJob(false)
    if (next !== 'export' && !props.canEdit) return
    opener.current = element ?? (document.activeElement instanceof HTMLElement ? document.activeElement : undefined)
    setMode(next); setError(''); setNotice(''); setPreview(undefined); setPreviewSvg(''); setIncoming(undefined)
    setIncomingFile(undefined); setImportBackground(false); setDestination('insert'); setExportPreview('')
    setSource(value || (next === 'mermaid' ? 'flowchart LR\n  A[Idea] --> B{Review?}\n  B -->|Yes| C[Build]\n  B -->|No| A' : next === 'chart' ? 'Month\tActual\tTarget\nJan\t18\t20\nFeb\t24\t22\nMar\t30\t25' : ''))
    if (next === 'export') {
      const frame = props.selection.length === 1 && props.objects.get(props.selection[0]!)?.kind === 'frame' ? props.selection[0]! : undefined
      setScope(frame ? 'frame' : props.selection.length ? 'selection' : 'all')
      setFrameId(frame ?? [...props.objects.values()].find(item => item.kind === 'frame')?.id ?? '')
      setName(file?.name.replace(/\.excalidraw$|\.json$/i, '') || props.title)
    }
    if (next === 'library') { setLibrarySelection([]); setLibraryName(''); setSearch(''); setLibraryImport(undefined); setSharingLibrary(false) }
  }
  function close() { if (!pending) { if (mode === 'library') setPinned(false); setMode(undefined); setError(''); props.close?.() } }
  async function run(callback: () => Promise<void>) {
    if (pending) return
    setPending(true); setError('')
    try { await callback() } catch (failure) { if (failure instanceof DOMException && failure.name === 'AbortError') setNotice('Operation canceled.'); else setError(failure instanceof Error ? failure.message : 'The operation failed.') }
    finally { setPending(false) }
  }
  const assets = (digest: string) => readDrawingAsset(props.board, digest)
  function checkAccess() {
    if (!eligible.current || activeBoard.current !== props.board) throw Error('Editing access changed. Reopen this canvas and try again.')
  }
  function checkItems(items: CanvasObject[], newBoard = false) {
    checkAccess()
    if (!items.length) throw Error('This file has no supported drawing elements.')
    validateDrawing(items, newBoard ? [] : [...current.current.objects.values()])
  }
  function insert(items: CanvasObject[], skipped = 0, keepLibrary = false, color?: string) {
    checkItems(items)
    const top = Math.max(0, ...Array.from(current.current.objects.values(), item => item.layer ?? 0))
    items = items.map((item, index) => ({ ...item, layer: Math.min(0x7fffffff, top + index + 1) }))
    current.current.insert(items, color)
    setNotice(`${items.length} element${items.length === 1 ? '' : 's'} added${skipped ? ` · ${skipped} unsupported` : ''}.`)
    if (!keepLibrary) setMode(undefined)
  }
  async function prepareAssets(staged: StagedDrawing) {
    const prepared = new Map<string, Blob>()
    let size = 0
    for (const [id, asset] of staged.assets) {
      checkAccess()
      const { png } = await normalizeImage(imageData(asset))
      size += png.size
      if (size > 64 * 1024 * 1024 || staged.assets.size > 1024) throw Error('The drawing exceeds the canvas image storage limit.')
      prepared.set(id, png)
    }
    return prepared
  }
  async function insertStaged(staged: StagedDrawing, keepLibrary = false, color?: string) {
    checkItems(staged.objects)
    const prepared = await prepareAssets(staged)
    checkItems(staged.objects)
    const items = await materializeDrawing(staged, prepared, props.board, props.session, checkAccess)
    insert(items, staged.skipped, keepLibrary, color)
  }
  async function chooseFile(chosen: File, handle?: DrawingHandle) {
    const raw = await readDrawingFile(chosen)
    if (!raw) return false
    const parsed = parseDrawing(raw)
    open('import')
    setIncoming(raw)
    setIncomingFile({ name: chosen.name, handle: /\.(excalidraw|json)$/i.test(chosen.name) ? handle : undefined })
    setNewTitle(chosen.name.replace(/\.[^.]+$/, '') || 'Drawing')
    setImportBackground(!!parsed.background)
    setNotice(chosen.name)
    return true
  }
  async function pickFile() {
    if (!supportsFileOpen) { input.current?.click(); return }
    try {
      const [handle] = await openDrawingHandle()
      if (handle && !await chooseFile(await handle.getFile(), handle)) throw Error('This image contains no editable drawing.')
    } catch (failure) {
      if (failure instanceof DOMException && failure.name === 'AbortError') return
      if (failure instanceof DOMException && ['SecurityError', 'NotSupportedError'].includes(failure.name)) { input.current?.click(); return }
      throw failure
    }
  }
  function paste(text: string) {
    if (!props.canEdit || mode || !text.trim()) return false
    if (/^\s*\{/.test(text)) {
      try {
        const raw = JSON.parse(text)
        if (raw?.type === 'excalidraw' || raw?.type === 'excalidraw/clipboard') {
          const parsed = parseDrawing(raw); open('import'); setIncoming(raw); setImportBackground(!!parsed.background); return true
        }
      } catch { /* Keep arbitrary pasted JSON as text. */ }
    }
    if (/^\s*(?:---[\s\S]*?---\s*)?(?:graph|flowchart|sequenceDiagram|classDiagram|erDiagram|stateDiagram|gantt|quadrantChart|timeline|pie|journey|mindmap|gitGraph)\b/i.test(text)) { open('mermaid', undefined, text); return true }
    const link = portableLink(text.trim())
    if (link && !link.startsWith('#') && !/\s/.test(text.trim())) { open('embed', undefined, link); return true }
    if (text.includes('\n')) {
      try { parseChart(text); open('chart', undefined, text); return true } catch { /* Keep malformed tabular input as text. */ }
    }
    return false
  }
  async function importCurrent() {
    const raw = incoming ?? JSON.parse(source)
    const newBoard = destination === 'new'
    const result = stageDrawing(raw, newBoard ? { x: 0, y: 0 } : props.position())
    checkItems(result.objects, newBoard)
    const prepared = await prepareAssets(result)
    const color = importBackground ? result.background : undefined
    if (newBoard) {
      if (current.current.saving) throw Error('Wait for the current canvas to finish saving before opening a new canvas.')
      if (new TextEncoder().encode(newTitle.trim()).length > 200) throw Error('The canvas name exceeds 200 bytes.')
      const created = await createImportedBoard(filename(newTitle), props.organization, { ...result, background: color }, prepared, props.session, checkAccess)
      if (!result.skipped && incomingFile && /\.(json|excalidraw)$/i.test(incomingFile.name)) await rememberFile(created.id, user, incomingFile.name, incomingFile.handle)
      setMode(undefined)
      current.current.newBoard(created)
    } else {
      checkItems(result.objects)
      const items = await materializeDrawing(result, prepared, props.board, props.session, checkAccess)
      insert(items, result.skipped, false, color)
    }
  }
  async function generate() {
    setPreview(undefined); setPreviewSvg('')
    const staged = mode === 'chart' ? { objects: chartObjects(parseChart(source, transpose), chartType, props.position()), assets: new Map<string, DrawingAsset>(), skipped: 0 } : await convertMermaid(source, props.position(), elbow)
    checkItems(staged.objects)
    // Normalize locally before previewing any image payload. This rejects bad
    // image bytes and keeps untrusted SVG documents out of the rendered DOM.
    const prepared = await prepareAssets(staged)
    const data = new Map<string, DrawingAsset>()
    for (const [id, png] of prepared) {
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(png)
      })
      data.set(id, { dataURL: url, mimeType: 'image/png' })
    }
    const map = new Map(staged.objects.map(item => [item.id, item]))
    const image = await drawingImage(staged.objects, map, async digest => data.get(digest)!, { background: true, dark: false, padding: 12, scale: .5 }, 'svg')
    setPreview({ ...staged, assets: data })
    setPreviewSvg(await image.text())
  }
  function saveLibrary(next: DrawingLibrary[]) {
    try { localStorage.setItem(libraryKey, JSON.stringify(writeLibrary(next))) }
    catch { throw Error('The browser library storage is full.') }
    setLibrary(next)
  }
  async function addLibrary() {
    const items = selectedObjects(props.objects, props.selection)
    const drawing = await exportDrawing(items, assets, props.background || props.themeBackground, props.objects)
    if (!drawing.elements.length) throw Error('Select drawing elements first.')
    saveLibrary([...library, { id: requestId(), name: libraryName.trim() || 'Untitled item', elements: drawing.elements, files: drawing.files }])
    setLibraryName('')
  }
  async function insertLibrary(ids: string[], position?: Point) {
    const items = library.filter(item => ids.includes(item.id))
    const result: StagedDrawing = { objects: [], assets: new Map(), skipped: 0 }
    for (const [index, item] of items.entries()) {
      const at = position ?? props.position()
      const drawing = stageDrawing(item, { x: at.x + index * 40, y: at.y + index * 40 })
      result.objects.push(...drawing.objects); result.skipped += drawing.skipped
      for (const [id, asset] of drawing.assets) result.assets.set(id, asset)
    }
    await insertStaged(result, pinned)
  }
  function dropLibrary(event: DragEvent, position: Point) {
    const id = event.dataTransfer.getData(libraryDrag)
    if (!id || !props.canEdit || !library.some(item => item.id === id)) return false
    event.preventDefault(); void run(() => insertLibrary([id], position)); return true
  }
  const selection = selectedObjects(props.objects, props.selection)
  const frames = [...props.objects.values()].filter(object => object.kind === 'frame')
  const frame = scope === 'frame' ? frames.find(item => item.id === frameId) ?? frames[0] : undefined
  const frameBounds = frame ? worldBounds(frame, props.objects) : undefined
  const targets = scope === 'frame' ? frame ? selectedObjects(props.objects, [frame.id]) : [] : scope === 'selection' ? selection : [...props.objects.values()]
  const drawingTargets = exportable(targets)
  const omitted = targets.filter(item => item.kind !== 'thread').length - drawingTargets.length
  const canvasColor = props.background || (dark ? '#211e1b' : '#faf9f6')
  let pixels = 0
  let dimensions: string | undefined
  if (mode === 'export' && format !== 'excalidraw') {
    try {
      const bounds = exportBounds(drawingTargets, props.objects, padding, frameBounds)
      pixels = Math.ceil(bounds.w * scale) * Math.ceil(bounds.h * scale)
      dimensions = `${Math.ceil(bounds.w * scale)} × ${Math.ceil(bounds.h * scale)} px`
    } catch { /* Empty selection is reported on export. */ }
  }
  async function exportFile(copy = false, saveMode?: 'new' | 'active') {
    if (!drawingTargets.length) throw Error('There are no drawing elements to export.')
    let handle: DrawingHandle | undefined
    let nameWithExtension = filename(name) + '.' + format
    if (!copy && format === 'excalidraw' && scope === 'all') {
      handle = saveMode === 'active' ? file?.handle : undefined
      if (saveMode === 'active' && file) {
        nameWithExtension = file.name
        if (handle && !await authorizeDrawingHandle(handle)) handle = undefined
      }
      if (saveMode === 'new' && supportsFileSave) {
        try { handle = await saveDrawingHandle(nameWithExtension) }
        catch (failure) { if (!(failure instanceof DOMException) || !['SecurityError', 'NotSupportedError'].includes(failure.name)) throw failure }
      }
    }
    const controller = new AbortController()
    exportController.current = controller
    setProgress(0)
    setBackgroundEligible(!copy && format === 'png')
    try {
      const scene = format === 'excalidraw' || embedded ? await exportDrawing(drawingTargets, assets, canvasColor, props.objects) : undefined
      let exportScale = scale
      if (copy && format === 'png') {
        const bounds = exportBounds(drawingTargets, props.objects, padding, frameBounds)
        exportScale = Math.min(scale, Math.sqrt(clipboardMaxPixels / (bounds.w * bounds.h)) * .99, 16_000 / Math.max(bounds.w, bounds.h))
      }
      const blob = format === 'excalidraw' ? jsonBlob(scene, 'application/vnd.excalidraw+json') : await drawingImage(drawingTargets, props.objects, assets, { background, backgroundColor: canvasColor, dark, padding, scale: exportScale, scene, watermark, frame: frameBounds, signal: controller.signal, progress: setProgress }, format)
      controller.signal.throwIfAborted()
      if (!copy) {
        if (handle) await writeDrawingHandle(handle, blob)
        else download(blob, nameWithExtension)
        if (format === 'excalidraw' && scope === 'all' && (saveMode === 'new' || saveMode === 'active' && handle || !file)) setFile(await rememberFile(props.board, user, handle?.name ?? nameWithExtension, handle))
      } else if (format === 'png') await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
      else if (format === 'excalidraw') await navigator.clipboard.writeText(JSON.stringify({ ...scene, type: 'excalidraw/clipboard' }))
      else if (typeof ClipboardItem !== 'undefined' && ClipboardItem.supports?.('image/svg+xml')) {
        await navigator.clipboard.write([new ClipboardItem({ 'image/svg+xml': blob, 'text/plain': new Blob([await blob.text()], { type: 'text/plain' }) })])
      } else await navigator.clipboard.writeText(await blob.text())
      setNotice(copy ? 'Copied to clipboard.' : handle ? `Saved ${handle.name}.` : saveMode === 'active' ? 'Downloaded a copy of the active file.' : 'Drawing exported.')
    } finally { setProgress(undefined); setBackgroundEligible(false); exportController.current = undefined }
  }
  async function previewExport() {
    const svg = await drawingImage(drawingTargets, props.objects, assets, { background, backgroundColor: canvasColor, dark, padding, scale: .25, watermark, frame: frameBounds }, 'svg')
    setExportPreview(await svg.text())
  }
  async function copyText() {
    const value = selection.map(item => item.text).filter(Boolean).join('\n')
    if (!value) throw Error('Select an object containing text or diagram source.')
    await navigator.clipboard.writeText(value)
    setNotice('Text copied to clipboard.')
  }
  function insertText(value: string, split = false, link?: string) {
    const lines = split ? value.split(/\r?\n/).filter(line => line.trim()) : [value]
    const at = props.position()
    let y = at.y
    const items = lines.map(text => {
      const content = text.replaceAll('\0', '')
      if (new TextEncoder().encode(content).length > 16_384) throw Error('A text object exceeds 16 KB. Split the text into lines.')
      const w = Math.max(228, Math.min(480, Math.max(...content.split(/\r?\n/).map(line => line.length)) * 10 + 32))
      const h = Math.max(86, content.split(/\r?\n/).reduce((height, line) => height + Math.max(1, Math.ceil(line.length / ((w - 32) / 10))) * 26, 26))
      const item: CanvasObject = { id: requestId(), kind: 'text', text: content, x: at.x - w / 2, y, w, h, link }
      y += h + 16
      return item
    })
    insert(items)
  }
  async function pastePlain(element?: HTMLElement) {
    open('text', element)
    try { setSource(await navigator.clipboard.readText()) } catch { /* The textarea also supports normal paste. */ }
  }
  function addEmbed() {
    let parsed: URL
    try { parsed = new URL(source.trim()) } catch { throw Error('Enter a valid HTTPS web address.') }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw Error('Enter a valid HTTPS web address.')
    const at = props.position()
    const item = { id: requestId(), kind: 'embed', link: portableLink(parsed.href)!, text: parsed.hostname, x: at.x - 220, y: at.y - 140, w: 440, h: 280 }
    insert([item as CanvasObject])
  }
  const heading = mode === 'import' ? 'Import drawing' : mode === 'export' ? 'Export drawing' : mode === 'library' ? 'Drawing library' : mode === 'mermaid' ? 'Mermaid diagram' : mode === 'chart' ? 'Data chart' : mode === 'text' ? 'Paste as plain text' : 'Web embed'
  const panel = mode && <dialog ref={dialog} className={"canvas-transfer" + (mode === "library" ? " canvas-library-panel" : "")} data-ui aria-label={heading} onCancel={event => { event.preventDefault(); close() }}>
    <header><h2 className={mode === 'library' ? 'inbox-heading m-0' : 'review-heading m-0'}>{heading}</h2><button className={buttonClass} aria-label="Close" disabled={pending} onClick={close}><X /></button></header>
    <div className="canvas-transfer-body">
      {mode === 'import' && <>
        <p>Insert a copy of the drawing here, or open it in a new canvas to save back to the original file.</p>
        <button type="button" className="review-button review-button-surface canvas-transfer-action" onClick={() => void run(pickFile)}><FileUp/> Choose drawing file</button>
        <input ref={input} type="file" hidden accept=".excalidraw,.json,.png,.svg" aria-label="Choose drawing file" onChange={event => {
          const file = event.target.files?.[0]; event.target.value = ''
          if (file) void run(async () => { if (!await chooseFile(file)) throw Error('This image contains no editable drawing.') })
        }} />
        {!incoming && <label>Drawing JSON<textarea value={source} placeholder="Paste an Excalidraw scene" onChange={event => setSource(event.target.value)} spellCheck={false} /></label>}
        {incoming !== undefined && <p className="canvas-transfer-summary">{parseDrawing(incoming).elements.length} elements ready to import.</p>}
        {local && !homeHeaders().Authorization && <p>Open this canvas from Scena Home to import a drawing into a new canvas.</p>}
        <label>Open in<ReviewSelect value={destination} onChange={event => setDestination(event.target.value as typeof destination)}><option value="insert">Current canvas</option><option value="new" disabled={shared || local && !homeHeaders().Authorization}>New canvas</option></ReviewSelect></label>
        {destination === 'new' && <label>Canvas name<input className={fieldClass} value={newTitle} onChange={event => setNewTitle(event.target.value)}/></label>}
        <label className="canvas-transfer-check"><input type="checkbox" checked={importBackground} onChange={event => setImportBackground(event.target.checked)}/> Use drawing background</label>
        <button className="review-button review-button-primary canvas-transfer-action" disabled={pending || (!incoming && !source.trim()) || destination === 'new' && (!newTitle.trim() || props.saving)} onClick={() => void run(importCurrent)}>{destination === 'new' ? 'Open new canvas' : 'Insert drawing'}</button>
      </>}
      {mode === 'export' && <>
        {file && <p className="canvas-transfer-summary">Active file: {file.name}</p>}<label>Filename<input className={fieldClass} value={name} onChange={event => setName(event.target.value)} /></label>
        <div className="canvas-transfer-row"><label>Format<ReviewSelect value={format} onChange={event => { setFormat(event.target.value as typeof format); setExportPreview('') }}><option value="excalidraw">Excalidraw JSON</option><option value="png">PNG image</option><option value="svg">SVG vector</option></ReviewSelect></label>
        <label>Area<ReviewSelect value={scope} onChange={event => { setScope(event.target.value as typeof scope); setExportPreview('') }}><option value="all">Entire drawing</option><option value="selection" disabled={!props.selection.length}>Selection</option><option value="frame" disabled={!frames.length}>Frame</option></ReviewSelect></label></div>
        {scope === 'frame' && <label>Frame<ReviewSelect value={frame?.id ?? ''} onChange={event => { setFrameId(event.target.value); setExportPreview('') }}>{frames.map(item => <option key={item.id} value={item.id}>{item.text || 'Frame'}</option>)}</ReviewSelect></label>}
        {format !== 'excalidraw' && <><div className="canvas-transfer-row"><label>Scale<ReviewSelect value={scale} onChange={event => { setScale(Number(event.target.value)); setExportPreview('') }}>{[.5, 1, 2, 3, 4].map(item => <option key={item} value={item}>{item}×</option>)}</ReviewSelect></label><label>Padding<input className={fieldClass} type="number" min="0" max="200" value={padding} onChange={event => { setPadding(Math.max(0, Math.min(200, Number(event.target.value)))); setExportPreview('') }}/></label></div>
        <label className="canvas-transfer-check"><input type="checkbox" checked={background} onChange={event => { setBackground(event.target.checked); setExportPreview('') }}/> Background</label>
        <label className="canvas-transfer-check"><input type="checkbox" checked={dark} onChange={event => { setDark(event.target.checked); setExportPreview('') }}/> Dark appearance</label>
        <label className="canvas-transfer-check"><input type="checkbox" checked={embedded} onChange={event => setEmbedded(event.target.checked)}/> Embed editable drawing data</label>
        <label className="canvas-transfer-check"><input type="checkbox" checked={watermark} onChange={event => { setWatermark(event.target.checked); setExportPreview('') }}/> Scena watermark</label>
        {dimensions && <p className="canvas-transfer-summary">{dimensions}{pixels > clipboardMaxPixels && format === 'png' ? ' · Tiled export. Clipboard image is reduced.' : ''}</p>}
        <button className="review-button review-button-surface canvas-transfer-action" disabled={pending || !drawingTargets.length} onClick={() => void run(previewExport)}><Image/> Preview</button>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: drawingImage generates the SVG locally from drawing objects. */}
        {exportPreview && <div className="canvas-transfer-preview" dangerouslySetInnerHTML={{ __html: exportPreview }} />}</>}
        {!!omitted && <p className="canvas-transfer-summary">{omitted} HTML artifact or nested canvas card{omitted === 1 ? '' : 's'} will be omitted. Use Scena capture for those previews.</p>}
        <div className="canvas-transfer-row"><button className="review-button review-button-primary canvas-transfer-action" disabled={pending || !drawingTargets.length} onClick={() => void run(() => exportFile())}><Download/> Download</button><button className="review-button review-button-surface canvas-transfer-action" disabled={pending || !drawingTargets.length} onClick={() => void run(() => exportFile(true))}>Copy {format === 'png' ? 'image' : format === 'svg' ? 'SVG' : 'Excalidraw'}</button></div>
        {format === 'excalidraw' && scope === 'all' && <div className="canvas-transfer-row"><button className="review-button review-button-surface canvas-transfer-action" disabled={pending || !drawingTargets.length} onClick={() => void run(() => exportFile(false, 'new'))}>Save as…</button>{file && <button className="review-button review-button-surface canvas-transfer-action" disabled={pending} onClick={() => void run(() => exportFile(false, 'active'))}>Save active file</button>}</div>}
        {selection.some(item => item.text) && <button className="review-button review-button-surface canvas-transfer-action" disabled={pending} onClick={() => void run(copyText)}>Copy text / diagram source</button>}
        {progress !== undefined && <div className="canvas-transfer-row"><progress aria-label="Export progress" value={progress} max={1}/><button className="review-button review-button-surface canvas-transfer-action" onClick={() => exportController.current?.abort()}>Cancel export</button>{backgroundEligible && <button className="review-button review-button-surface canvas-transfer-action" onClick={() => { setBackgroundJob(true); setMode(undefined) }}>Run in background</button>}</div>}
      </>}
      {mode === 'library' && <>
        <div className="canvas-transfer-row"><button className="review-button review-button-surface canvas-transfer-action" onClick={() => input.current?.click()}><FileUp/> Import</button><button className="review-button review-button-surface canvas-transfer-action" disabled={!library.length} onClick={() => download(jsonBlob(writeLibrary(library)), 'drawing.excalidrawlib')}><Download/> Export</button></div>
        <input ref={input} type="file" hidden accept=".excalidrawlib,.json" aria-label="Choose library file" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void run(async () => {
          if (file.size > 96 * 1024 * 1024) throw Error('The library exceeds the file limit.')
          const items = readLibrary(JSON.parse(await file.text()))
          for (const item of items) stageDrawing(item, { x: 0, y: 0 })
          if (!items.length) throw Error('The library has no supported items.')
          setLibraryImport(items); setLibraryImportSelection(items.map(item => item.id))
        }) }} />
        {libraryImport && <><p className="canvas-transfer-summary">{libraryImport.length} items ready to add</p><ul className="canvas-library-list">{libraryImport.map(item => <li key={item.id}><input type="checkbox" aria-label={`Import ${item.name}`} checked={libraryImportSelection.includes(item.id)} onChange={() => setLibraryImportSelection(ids => ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])}/><LibraryThumb item={item}/>{item.name}</li>)}</ul><div className="canvas-transfer-row"><button className="review-button review-button-primary canvas-transfer-action" disabled={pending || !libraryImportSelection.length} onClick={() => void run(async () => { saveLibrary([...library, ...libraryImport.filter(item => libraryImportSelection.includes(item.id))]); setLibraryImport(undefined) })}>Add library items</button><button className="review-button review-button-surface canvas-transfer-action" onClick={() => setLibraryImport(undefined)}>Cancel</button></div></>}
        {props.selection.length > 0 && <div className="canvas-transfer-row"><label>Item name<input className={fieldClass} placeholder="Reusable element" value={libraryName} onChange={event => setLibraryName(event.target.value)}/></label><button className="review-button review-button-surface canvas-transfer-action" disabled={pending} onClick={() => void run(addLibrary)}><Plus/> Add selection</button></div>}
        <label className="canvas-transfer-check"><input type="checkbox" checked={pinned} onChange={event => setPinned(event.target.checked)}/> Keep library open</label>
        <PanelSearch form label="Search library" placeholder="Search library" value={search} onChange={setSearch} />
        {!library.length && <p className="canvas-transfer-summary"><Library/> Add a selection or import a library to reuse drawing elements.</p>}
        <ul className="canvas-library-list">{library.filter(item => item.name.toLowerCase().includes(search.toLowerCase())).map(item => <li key={item.id}>
          <input type="checkbox" aria-label={`Select ${item.name}`} checked={librarySelection.includes(item.id)} onChange={() => setLibrarySelection(ids => ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])}/>
          <button className="review-button canvas-library-item" draggable={!pending} onDragStart={event => { event.dataTransfer.setData(libraryDrag, item.id); event.dataTransfer.effectAllowed = 'copy' }} onClick={() => void run(() => insertLibrary([item.id]))} disabled={pending}><LibraryThumb item={item}/><span><strong>{item.name}</strong><small>{item.elements.length} elements</small></span></button>
          <button className={buttonClass} title="Remove item" aria-label={`Remove ${item.name}`} onClick={() => void run(async () => saveLibrary(library.filter(entry => entry.id !== item.id)))}><Trash2/></button>
        </li>)}</ul>
        {librarySelection.length > 0 && <div className="canvas-transfer-row"><button className="review-button review-button-primary canvas-transfer-action" disabled={pending} onClick={() => void run(() => insertLibrary(librarySelection))}>Insert selected items</button><button className="review-button review-button-surface canvas-transfer-action" onClick={() => setSharingLibrary(true)}>Share selected items</button></div>}
        {sharingLibrary && librarySelection.length > 0 && <><p>Download the selected items to share them or submit them to the public library.</p><button className="review-button review-button-surface canvas-transfer-action" onClick={() => download(jsonBlob(writeLibrary(library.filter(item => librarySelection.includes(item.id)))), 'selected.excalidrawlib')}>Download selected items</button><a href="https://github.com/excalidraw/excalidraw-libraries#readme" target="_blank" rel="noopener noreferrer">Publication instructions</a></>}
        {!!library.length && (resetLibrary ? <div className="canvas-transfer-row"><button className="review-button review-button-surface canvas-transfer-action" onClick={() => { void run(async () => saveLibrary([])); setResetLibrary(false) }}>Clear all items</button><button className="review-button review-button-surface canvas-transfer-action" onClick={() => setResetLibrary(false)}>Cancel</button></div> : <button className="review-button review-button-surface canvas-transfer-action" onClick={() => setResetLibrary(true)}>Reset library</button>)}
        <a href="https://libraries.excalidraw.com/" target="_blank" rel="noopener noreferrer">Browse public Excalidraw libraries</a><p>Download a library from the catalog, then use Import to preview and choose its items.</p>
      </>}
      {(mode === 'chart' || mode === 'mermaid') && <>
        {mode === 'chart' && <><div className="canvas-transfer-row"><label>Chart style<ReviewSelect disabled={pending} value={chartType} onChange={event => { setChartType(event.target.value as ChartType); setPreview(undefined); setPreviewSvg('') }}><option value="bar">Bar</option><option value="line">Line</option><option value="radar">Radar</option></ReviewSelect></label><label className="canvas-transfer-check"><input type="checkbox" disabled={pending} checked={transpose} onChange={event => { setTranspose(event.target.checked); setPreview(undefined); setPreviewSvg('') }}/> Swap rows and columns</label></div></>}
        {mode === 'mermaid' && <label className="canvas-transfer-check"><input type="checkbox" disabled={pending} checked={elbow} onChange={event => { setElbow(event.target.checked); setPreview(undefined); setPreviewSvg('') }}/> Orthogonal arrows</label>}
        <label>{mode === 'chart' ? 'Spreadsheet data' : 'Mermaid source'}<textarea className="canvas-source" disabled={pending} value={source} spellCheck={false} onChange={event => { setSource(event.target.value); setPreview(undefined); setPreviewSvg('') }}/></label>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: drawingImage generates the SVG after prepareAssets normalizes images to PNG. */}
        {previewSvg && <div className="canvas-transfer-preview" dangerouslySetInnerHTML={{ __html: previewSvg }} />}
        {preview && <p className="canvas-transfer-summary">{preview.objects.length} {preview.objects.some(item => item.kind === 'image') ? 'elements including image-based diagrams' : 'editable elements'}</p>}
        <div className="canvas-transfer-row"><button className="review-button review-button-surface canvas-transfer-action" disabled={pending} onClick={() => void run(generate)}><Image/> Preview</button><button className="review-button review-button-primary canvas-transfer-action" disabled={pending || !preview} onClick={() => void run(async () => { if (preview) await insertStaged(preview) })}>Insert {mode === 'chart' ? 'chart' : 'diagram'}</button></div><button className="review-button review-button-surface canvas-transfer-action" disabled={pending} onClick={() => open('text', undefined, source)}>Paste as plain text</button>
      </>}
      {mode === 'text' && <><label>Text<textarea value={source} onChange={event => setSource(event.target.value)}/></label><label className="canvas-transfer-check"><input type="checkbox" checked={splitText} onChange={event => setSplitText(event.target.checked)}/> Split into separate lines</label><button className="review-button review-button-primary canvas-transfer-action" disabled={pending || !source.trim()} onClick={() => void run(async () => insertText(source, splitText))}>Insert text</button></>}
      {mode === 'embed' && <><label>Web address<input className={fieldClass} type="url" placeholder="https://…" value={source} onChange={event => setSource(event.target.value)}/></label><p>Supported providers open on the canvas when activated. Other links open in a new tab.</p><button className="review-button review-button-primary canvas-transfer-action" disabled={pending || !source.trim()} onClick={() => void run(async () => addEmbed())}>Insert embed</button><button className="review-button review-button-surface canvas-transfer-action" disabled={pending || !portableLink(source.trim())} onClick={() => void run(async () => insertText(portableLink(source.trim())!, false, portableLink(source.trim())))}>Insert linked text</button></>}
      {pending && <p role="status">Working…</p>}{notice && <p role="status">{notice}</p>}{error && <p role="alert" className="canvas-transfer-error">{error}</p>}
    </div>
  </dialog>
  const backgroundPanel = backgroundJob && <section className="canvas-transfer-export-job" aria-label="Background export" data-ui>
    {pending ? <><p>Exporting PNG…</p><progress aria-label="Export progress" value={progress ?? 0} max={1}/>
      <div className="canvas-transfer-row"><button className={buttonClass} onClick={() => { setBackgroundJob(false); setMode('export') }}>Show export</button><button className={buttonClass} onClick={() => exportController.current?.abort()}>Cancel export</button></div></>
      : <><p role={error ? 'alert' : 'status'}>{error || notice || 'Export finished.'}</p><button type="button" className={buttonClass} aria-label="Dismiss export result" onClick={() => { setBackgroundJob(false); setNotice(''); setError('') }}><X/></button></>}
  </section>
  return { open, paste, pastePlain, chooseFile, dropLibrary, libraryDrag, panel: <>{panel}{backgroundPanel}</>, pending, notice: !mode && !backgroundJob && notice, clearNotice: () => setNotice('') }
}

import type { McpUiHostContext } from '@modelcontextprotocol/ext-apps'
import { ArrowLeft, ArrowUpRight, ChevronRight, FileText, Maximize2, MessagesSquare, Minimize2, PanelsTopLeft } from 'lucide-react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Canvas } from './Canvas'
import { Create } from './Create'
import { Draft } from './Draft'
import { Review } from './Review'
import { app, call, failure, isRecord, nextOffset, resultData, rows, str, type Data } from './tools'
import './theme.css'
import './widget.css'

type Collection = 'reviews' | 'canvases'
type Access = { canvases: boolean, canCreateCanvas: boolean }
type Catalog = Access & { kind: Collection, items: Data[], next: number | null }
type Detail = { kind: 'draft', data: Data } | { kind: 'review', data: Data, thread?: string } | { kind: 'canvas', data: Data }
type Page = Catalog | Detail | (Access & { kind: 'create' })

function pageOf(data: Data, input: Data = {}): Page {
  if (data.draft === true && str(data.revision)) return { kind: 'draft', data }
  if (data.start === 'create') {
    return { kind: 'create', canvases: data.can_read_canvases === true, canCreateCanvas: data.can_create_canvas === true }
  }
  for (const kind of ['reviews', 'canvases'] as const) {
    if (!(kind in data)) continue
    const items = rows(data[kind])
    if (items.some(item => kind === 'reviews' ? !str(item.review_id) || !str(item.revision) : !str(item.canvas_id))) {
      throw new Error('Invalid Scena catalog entry.')
    }
    return {
      kind, items, next: nextOffset(data.next_offset),
      canvases: kind === 'canvases' || data.can_read_canvases === true,
      canCreateCanvas: (kind === 'canvases' ? data.can_write : data.can_create_canvas) === true,
    }
  }
  if (str(data.canvas_id)) return { kind: 'canvas', data }
  if (str(data.review_id) && str(data.revision)) {
    if ('messages' in data) {
      rows(data.messages)
      nextOffset(data.next_offset)
    }
    return { kind: 'review', data, thread: str(input.thread_id) }
  }
  throw new Error('Scena could not display this result.')
}

function CatalogRows({ page, open }: { page: Catalog, open: (row: Data) => void }) {
  const review = page.kind === 'reviews'
  const Icon = review ? FileText : PanelsTopLeft
  if (!page.items.length) return <p className="notice">No {page.kind} available.</p>
  return page.items.map(item => {
    const id = str(review ? item.review_id : item.canvas_id)
    const title = str(item.title) || (review ? 'Untitled review' : 'Untitled canvas')
    const org = isRecord(item.organization) && str(item.organization.name)
    const date = new Date(str(item.updated_at))
    const updated = Number.isFinite(date.valueOf()) && date.toLocaleDateString(undefined, { dateStyle: 'medium' })
    return <button key={id} aria-label={title} className="catalog-row" onClick={() => open(item)}>
      <Icon className="row-symbol" />
      <span className="min-w-0 flex-1">
        <strong className="block truncate">{title}</strong>
        <small className="block truncate">
          {[org, updated, typeof item.version === 'number' && 'v' + item.version].filter(Boolean).join(' · ')}
        </small>
      </span>
      {review && typeof item.open_threads === 'number' && item.open_threads > 0 &&
        <small className="flex items-center gap-1"><MessagesSquare />{item.open_threads} open</small>}
      <ChevronRight />
    </button>
  })
}

function Workspace({ initial, host }: { initial: Page, host: McpUiHostContext }) {
  const [history, setHistory] = useState<Page[]>([])
  const [page, setPage] = useState(initial)
  const [showCreate, setShowCreate] = useState(false)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const creating = page.kind === 'create' || showCreate
  const pt = /^pt(-|$)/i.test(host.locale ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const previous = history.at(-1)
  const tools = !!app.getHostCapabilities()?.serverTools
  const canOpen = (kind: Collection) => tools || (creating && page.kind === kind)
  const links = !!app.getHostCapabilities()?.openLinks
  const fullscreen = host.displayMode === 'fullscreen'
  const mode = fullscreen ? 'inline' : 'fullscreen'

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true)
    setError('')
    try { await action() }
    catch (err) { setError(failure(err)) }
    finally { setBusy(false) }
  }

  function push(next: Detail) {
    setHistory([...history, page])
    setPage(next)
    setError('')
  }

  function catalog(kind: Collection, offset?: number) {
    if (creating && page.kind === kind && !(kind === 'canvases' && unconfirmed)) {
      setShowCreate(false)
      setError('')
      return
    }
    void run(async () => {
      const result = pageOf(await call('list_' + kind, offset ? { offset } : {}))
      if (result.kind !== kind) throw new Error('Unexpected catalog.')
      if (offset && page.kind === kind) {
        result.next = nextOffset(result.next, offset)
        const id = kind === 'reviews' ? 'review_id' : 'canvas_id'
        const items = new Map(page.items.map(item => [item[id], item]))
        for (const item of result.items) items.set(item[id], item)
        result.items = [...items.values()]
      }
      setPage(result)
      setShowCreate(false)
    })
  }

  function createCanvas(title: string, organization_id: string) {
    if (unconfirmed || !tools || !('canCreateCanvas' in page && page.canCreateCanvas)) return
    void run(async () => {
      // Creation is non-idempotent. Never replay an ambiguous write.
      try {
        const data = await call('create_canvas', { title, organization_id })
        if (!str(data.canvas_id) || !Number.isSafeInteger(data.version)) throw new Error()
        setShowCreate(false)
        // Returning to a catalog after creation requires a fresh first page.
        if (page.kind === 'canvases') setPage({ kind: 'canvas', data })
        else push({ kind: 'canvas', data })
      } catch {
        setUnconfirmed(true)
      }
    })
  }

  function openCanvas(canvas_id: string) {
    void run(async () => {
      const data = await call('read_canvas', { canvas_id })
      if (data.canvas_id !== canvas_id) throw new Error('Unexpected canvas.')
      push({ kind: 'canvas', data })
    })
  }

  function openReview(review_id: string) {
    void run(async () => {
      const data = await call('show_review', { review_id })
      if (data.review_id !== review_id || !str(data.revision)) throw new Error('Unexpected review.')
      push({ kind: 'review', data })
    })
  }

  function replaceCanvas(data: Data) {
    setPage({ kind: 'canvas', data })
  }

  function openItem(data: Data) {
    if (busy) return
    if (page.kind === 'reviews') push({ kind: 'review', data })
    if (page.kind === 'canvases') {
      if (tools) openCanvas(str(data.canvas_id))
      else push({ kind: 'canvas', data })
    }
  }

  const detail = 'data' in page
  const list = page.kind === 'review' ? 'reviews' : 'canvases'
  const url = detail && page.kind !== 'draft' ? str(page.kind === 'review' ? page.data.review_url : page.data.canvas_url) : ''
  function back() {
    if (!previous) return catalog(list)
    setHistory(history.slice(0, -1))
    setPage(previous)
    setError('')
  }

  return <main className="workspace" data-detail={detail || undefined} aria-busy={busy}>
    <header className="masthead">
      {page.kind === 'draft' ? <>
        <span className="brand" role="img" aria-label="Scena" />
        <h1 className="flex-1 truncate">{pt ? 'Rascunho' : 'Draft'}</h1>
        <small>{pt ? 'Sem publicar' : 'Unpublished'}</small>
      </> : detail ? <>
        {(tools || previous) && <button className="icon" disabled={busy} aria-label={'Back to ' + (previous?.kind ?? list)} onClick={back}>
          <ArrowLeft />
        </button>}
        <h1 className="flex-1 truncate" title={str(page.data.title)}>{str(page.data.title) || 'Scena ' + page.kind}</h1>
        {links && url && <button className="primary" disabled={busy} aria-label="Open in Scena" title="Open in Scena"
          onClick={() => run(async () => {
            const link = new URL(url)
            if (link.protocol !== 'https:' || link.username || link.password) throw new Error('Invalid Scena link.')
            if ((await app.openLink({ url })).isError) throw new Error('The host could not open Scena.')
          })}>
          <span className="open-label">Open in Scena</span><ArrowUpRight />
        </button>}
      </> : <>
        <span className="brand" role="img" aria-label="Scena" />
        <nav className="flex flex-1 gap-0.5" aria-label="Catalog">
          <button disabled={busy || !canOpen('reviews')} aria-pressed={!creating && page.kind === 'reviews'}
            onClick={() => catalog('reviews')}>{pt ? 'Revisões' : 'Reviews'}</button>
          {page.canvases && <button disabled={busy || !canOpen('canvases')} aria-pressed={!creating && page.kind === 'canvases'}
            onClick={() => catalog('canvases')}>Canvases</button>}
          <button disabled={busy} aria-pressed={creating}
            onClick={() => { setShowCreate(true); setError('') }}>{pt ? 'Criar' : 'Create'}</button>
        </nav>
      </>}
      {host.availableDisplayModes?.includes(mode) && <button className="icon" disabled={busy}
        aria-label={fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
        onClick={() => run(async () => {
          const result = await app.requestDisplayMode({ mode })
          updateHost({ displayMode: result.mode })
        })}>{fullscreen ? <Minimize2 /> : <Maximize2 />}</button>}
    </header>
    {error && <p role="alert">{error}</p>}
    {!links && url.startsWith('https://') && <small className="px-3 py-1 break-all">{url}</small>}
    {page.kind === 'draft' && <Draft data={page.data} pt={pt} />}
    {page.kind === 'review' && <Review tools={tools} data={page.data} thread={page.thread} />}
    {page.kind === 'canvas' && <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <Canvas tools={tools} key={str(page.data.canvas_id)} data={page.data} call={call}
        replaceCanvas={replaceCanvas} openReview={openReview} openCanvas={openCanvas} />
    </div>}
    {!detail && <section className="catalog" hidden={!creating} aria-label={pt ? 'Criar' : 'Create'}>
      <Create pt={pt} canCreateCanvas={page.canCreateCanvas} busy={busy}
        createCanvas={tools ? createCanvas : undefined} unconfirmed={unconfirmed} />
    </section>}
    {!detail && page.kind !== 'create' && <section className="catalog" hidden={creating} aria-label={page.kind}>
      <CatalogRows page={page} open={openItem} />
      {tools && page.next !== null && <button className="mx-auto my-2" disabled={busy}
        onClick={() => catalog(page.kind, page.next!)}>Load more</button>}
    </section>}
  </main>
}

const root = createRoot(document.getElementById('root')!)
let input: Data = {}
let host: McpUiHostContext = {}
let initial: Page | undefined
let generation = 0

function updateHost(changes: McpUiHostContext = {}) {
  host = { ...host, ...changes }
  const html = document.documentElement
  html.dataset.theme = host.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  html.dataset.mode = host.displayMode ?? 'inline'
  const size = host.containerDimensions
  html.style.setProperty('--height', size && 'height' in size && size.height > 0 ? size.height + 'px' : '')
  html.style.setProperty('--max-height', size && 'maxHeight' in size && size.maxHeight ? size.maxHeight + 'px' : '')
  const inset = host.safeAreaInsets
  document.getElementById('root')!.style.padding = inset
    ? [inset.top, inset.right, inset.bottom, inset.left].map(n => n + 'px').join(' ')
    : ''
  if (initial) root.render(<Workspace key={generation} initial={initial} host={host} />)
}

function showError(error: unknown) {
  initial = undefined
  root.render(<p role="alert">{failure(error)}</p>)
}

root.render(<p role="status" className="notice">Loading Scena…</p>)
app.ontoolinput = params => { input = params.arguments ?? {} }
app.ontoolresult = result => {
  try {
    initial = pageOf(resultData(result), input)
    generation++
    updateHost()
  } catch (error) { showError(error) }
}
app.ontoolcancelled = () => showError(new Error('Request cancelled.'))
app.onhostcontextchanged = updateHost
app.onteardown = () => {
  initial = undefined
  root.unmount()
  return {}
}
app.connect().then(() => updateHost(app.getHostContext())).catch(showError)

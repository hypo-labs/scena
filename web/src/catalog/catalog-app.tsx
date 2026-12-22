import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDownWideNarrow, LayoutGrid, PanelsTopLeft, Plus, Rows3, Search } from 'lucide-react'
import type { HostedAccount } from '../access/hosted-app'
import { isRecord } from '../preview/preview-protocol'
import { CanvasItem, validBoard, type BoardSummary } from './canvas-item'
import { hostedWrite } from '../access/hosted-api'
import { ArtifactItem } from './artifact-item'
import { ReviewButton } from '../ui/review-controls'
import { DeleteResourceDialog, type DeleteResource } from '../ui/delete-resource'
import { CatalogHeader } from '../ui/review-theme'

export type ReviewSummary = {
  can_delete?: boolean
  latest_message?: string | null
  review: string
  title: string
  revision: string
  version: number
  open_threads: number
  total_threads: number
  created_at: string
  updated_at: string
}

function validReviewSummary(value: unknown): value is ReviewSummary {
  return isRecord(value) && (value.latest_message == null || typeof value.latest_message === 'string') &&
    (value.can_delete === undefined || typeof value.can_delete === 'boolean') &&
    typeof value.review === 'string' && typeof value.title === 'string' &&
    typeof value.revision === 'string' && typeof value.version === 'number' &&
    typeof value.open_threads === 'number' && typeof value.total_threads === 'number' &&
    typeof value.updated_at === 'string'
}

type CatalogList<T> =
  | { status: 'loading' | 'denied' }
  | { status: 'ready', items: T[] }
  | { status: 'failed', items?: T[] }

export function CatalogApp({ account }: { account?: HostedAccount }) {
  const local = document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'local'
  const [boardList, setBoardList] = useState<CatalogList<BoardSummary>>({ status: 'loading' })
  const [deleting, setDeleting] = useState<DeleteResource>()
  const [creating, setCreating] = useState(false)
  const [organizations, setOrganizations] = useState<{id: string, name: string}[]>()
  const [organization, setOrganization] = useState('')
  const [title, setTitle] = useState('')
  const [reviewList, setReviewList] = useState<CatalogList<ReviewSummary>>({ status: 'loading' })
  const [publishError, setPublishError] = useState('')
  const [publishing, setPublishing] = useState(false)
  const [retrying, setRetrying] = useState(false)
  const [conversations, setConversations] = useState(false)
  const [compact, setCompact] = useState(false)
  const [openOnly, setOpenOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('Recent')
  const authenticated = !!account
  const sessionEnded = useRef(account?.onSessionEnded)
  useLayoutEffect(() => { sessionEnded.current = account?.onSessionEnded }, [account?.onSessionEnded])
  const activeLoad = useRef<AbortController>(null)
  const fileInput = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    activeLoad.current?.abort()
    const controller = new AbortController()
    activeLoad.current = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])

    async function loadList<T>(
      url: string,
      valid: (value: unknown) => value is T,
      setList: (update: (previous: CatalogList<T>) => CatalogList<T>) => void,
    ) {
      try {
        const response = await fetch(url, { signal, cache: 'no-store' })
        if (controller.signal.aborted) return
        if (response.status === 401 && authenticated) {
          controller.abort()
          setReviewList({ status: 'denied' })
          setBoardList({ status: 'denied' })
          sessionEnded.current?.()
          return
        }
        if (response.status === 401 || response.status === 403) {
          setList(() => ({ status: 'denied' }))
          return
        }
        if (response.status === 408 || response.status === 429 || response.status >= 500) throw Error()
        if (!response.ok) {
          setList(() => ({ status: 'failed' }))
          return
        }
        const items: unknown = await response.json()
        if (!Array.isArray(items) || !items.every(valid)) throw Error()
        if (!controller.signal.aborted) setList(() => ({ status: 'ready', items }))
      } catch {
        if (!controller.signal.aborted) {
          setList(previous => ({ status: 'failed', items: 'items' in previous ? previous.items : undefined }))
        }
      }
    }

    try {
      await Promise.all([
        loadList('/api/reviews', validReviewSummary, setReviewList),
        loadList('/api/boards', validBoard, setBoardList),
      ])
    } finally {
      if (activeLoad.current === controller) activeLoad.current = null
    }
  }, [authenticated])

  useEffect(() => {
    void load()
    const reload = () => {
      if (document.visibilityState === 'visible' && !activeLoad.current) void load()
    }
    const timer = window.setInterval(reload, 5000)
    document.addEventListener('visibilitychange', reload)
    return () => {
      activeLoad.current?.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [load])

  useEffect(() => {
    if (!account || !creating) return
    const controller = new AbortController()
    void fetch('/api/organizations', { signal: controller.signal }).then(async response => {
      if (!response.ok) throw Error()
      const data = await response.json() as { organizations: { id: string, name: string, role: string | null }[] }
      setOrganizations(data.organizations.filter(org => org.role))
    }).catch(() => {
      if (!controller.signal.aborted) setPublishError('Could not load organizations. Reopen the form to try again.')
    })
    return () => controller.abort()
  }, [authenticated, creating])

  async function createBoard() {
    if (!title.trim() || publishing) return
    setPublishing(true)
    setPublishError('')
    const payload = { title: title.trim(), organization_id: organization || organizations?.[0]?.id }
    try {
      const response = await (account ? hostedWrite('/api/boards', account.session, payload) :
        fetch('/api/boards', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }))
      if (response.status === 401 && account) return account.onSessionEnded()
      if (!response.ok) throw Error()
      const board: unknown = await response.json()
      if (!isRecord(board) || typeof board.id !== 'string') throw Error()
      location.assign('/boards/' + encodeURIComponent(board.id))
    } catch {
      setPublishError('Could not create the canvas. Try again.')
    } finally {
      setPublishing(false)
    }
  }

  async function handleFile(file: File | undefined) {
    if (!file) return
    setPublishing(true)
    setPublishError('')
    try {
      const html = await file.text()
      const title = file.name.replace(/\.html?$/i, '').trim() || undefined
      const response = await fetch('/api/publish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html, title }),
      })
      if (!response.ok) {
        const message = await response.text()
        throw Error(message || `Publish failed (${response.status})`)
      }
      const created = await response.json() as { review_id: string }
      location.href = `/reviews/${created.review_id}`
    } catch (err) {
      setPublishError(err instanceof Error ? err.message : 'Failed to publish HTML')
    } finally {
      setPublishing(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  const reviews = 'items' in reviewList ? reviewList.items ?? [] : []
  const boards = 'items' in boardList ? boardList.items ?? [] : []
  const loading = reviewList.status === 'loading' || !conversations && boardList.status === 'loading'
  const complete = reviewList.status === 'ready' && (conversations || boardList.status === 'ready')
  const failed = reviewList.status === 'failed' || boardList.status === 'failed'
  const stale = (reviewList.status === 'failed' && reviews.length > 0) ||
    (boardList.status === 'failed' && boards.length > 0)
  const discussions = reviews.filter(item => item.total_threads > 0)
  const search = query.trim().toLocaleLowerCase()
  const count = reviews.length + boards.length
  const shown = (conversations ? discussions : [...reviews, ...boards]).filter(item =>
    (!conversations || !openOnly || 'review' in item && item.open_threads > 0) && item.title.toLocaleLowerCase().includes(search))
  if (!conversations) shown.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  if (sort === 'Title') shown.sort((a, b) => a.title.localeCompare(b.title))
  if (sort === 'Oldest') shown.reverse()
  const view = conversations ? 'reviews' : compact ? 'list' : 'gallery'

  return (
    <div className="catalog h-dvh overflow-y-auto">
      <CatalogHeader account={account}>
        <ReviewButton className="inline-flex items-center gap-2 px-3" aria-expanded={creating}
          onClick={() => { setCreating(!creating); setPublishError('') }}>
          <PanelsTopLeft aria-hidden="true" size={18} strokeWidth={1.55} />New canvas
        </ReviewButton>
        {!account && !local && <>
          <input ref={fileInput} type="file" accept=".html,.htm,text/html" className="hidden"
            onChange={event => void handleFile(event.target.files?.[0])} />
          <ReviewButton disabled={publishing} aria-label="Publish HTML" title="Publish HTML"
            className="grid place-items-center" onClick={() => fileInput.current?.click()}>
            <Plus size={19} strokeWidth={1.6} />
          </ReviewButton>
        </>}
      </CatalogHeader>
      <main className="mx-auto max-w-[1240px] px-5 pt-6 pb-20 sm:px-8 sm:pt-10 lg:px-12">
        <header className="mb-3 flex flex-col gap-5 sm:mb-6 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="m-0 font-heading text-[2.625rem] leading-[1.06] font-[495] tracking-[-.038em] sm:text-[3.5rem]">
            {authenticated ? 'Your' : 'Private'} <em className="font-[445] text-[var(--margin-rust)]">
              {conversations ? 'reviews' : 'artifacts'}
            </em>
          </h1>
          {count > 0 && <label className="catalog-search flex h-11 w-full items-center gap-2.5 rounded-full border border-solid border-border px-4 sm:max-w-[275px]">
            <Search aria-hidden="true" size={18} strokeWidth={1.6} className="shrink-0 text-muted" />
            <input type="search" aria-label="Search by title" placeholder="Search by title"
              value={query} onChange={event => setQuery(event.target.value)} />
          </label>}
        </header>
        {creating && <form className="my-5 flex flex-wrap items-center gap-2" onSubmit={event => {
          event.preventDefault()
          void createBoard()
        }}>
          <label className="catalog-search flex h-11 grow items-center rounded-control border border-solid border-border px-4">
            <input autoFocus required aria-label="Canvas name" placeholder="Canvas name" maxLength={100}
              value={title} onChange={event => setTitle(event.target.value)} />
          </label>
          {organizations?.length === 0 && <p>Join an organization to create a canvas.</p>}
          {organizations && organizations.length > 1 && <select aria-label="Organization"
            className="h-11 rounded-control border border-solid border-border bg-panel px-2 text-inherit"
            value={organization || organizations[0]?.id} onChange={e => setOrganization(e.target.value)}>
            {organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
          </select>}
          <ReviewButton type="submit" primary disabled={publishing || !title.trim() || authenticated && !organizations?.length}>Create canvas</ReviewButton>
          <ReviewButton type="button" onClick={() => setCreating(false)}>Cancel</ReviewButton>
        </form>}
        {account?.signOutError && <p role="alert">Could not sign out. Try again.</p>}
        {publishError && <p role="alert" className="text-sm text-[color:var(--margin-rust)]">{publishError}</p>}
        {(failed || reviewList.status === 'denied' || boardList.status === 'denied') &&
          <div className="flex flex-wrap items-center gap-3 text-sm text-[color:var(--margin-rust)]">
            <div role="status">
              {reviewList.status === 'denied' && <p>You don’t have access to HTML artifacts.</p>}
              {boardList.status === 'denied' && <p>You don’t have access to canvases.</p>}
              {reviewList.status === 'failed' && <p>Could not load HTML artifacts.</p>}
              {boardList.status === 'failed' && <p>Could not load canvases.</p>}
              {stale && <p className="text-muted">Some results may be out of date.</p>}
            </div>
            {failed && <ReviewButton disabled={retrying} onClick={() => {
              setRetrying(true)
              void load().finally(() => setRetrying(false))
            }}>{retrying ? 'Retrying…' : 'Try again'}</ReviewButton>}
          </div>}
        {loading && <p role="status" className="text-muted">{conversations ? 'Loading reviews…' : 'Loading artifacts…'}</p>}
        {complete && !count && !creating && <section className="py-16 text-center">
          <h2 className="review-heading">{authenticated ? 'No artifacts available' : 'No artifacts published yet'}</h2>
          {local ? <p>Open an HTML file with <code>scena open</code> or create a canvas.</p> : authenticated ? <p>Open a shared link to request access.</p> : <>
            <ReviewButton primary disabled={publishing} onClick={() => fileInput.current?.click()}>
              {publishing ? 'Publishing…' : 'Publish HTML'}
            </ReviewButton>
            <p>Or publish a standalone HTML file from your workspace.</p>
            <code className="text-sm [overflow-wrap:anywhere]">scena publish ./artifact.html --remote {location.origin}</code>
          </>}
        </section>}
        {count > 0 && <>
          <div className="catalog-tools flex flex-wrap items-center justify-between border-0 border-b border-solid border-border">
            <div role="group" aria-label="Catalog view" className="flex gap-3 sm:gap-6">
              <ReviewButton className="catalog-tab" aria-pressed={!conversations} onClick={() => setConversations(false)}>
                Artifacts <span>{count}</span>
              </ReviewButton>
              <ReviewButton className="catalog-tab" aria-pressed={conversations} onClick={() => setConversations(true)}>
                Reviews <span>{discussions.length}</span>
              </ReviewButton>
            </div>
            <div className="flex items-center gap-1">
              <label className="relative inline-flex min-h-11 items-center gap-1.5 px-1 text-muted">
                <ArrowDownWideNarrow size={17} strokeWidth={1.6} aria-hidden="true" className="max-sm:hidden" />
                {sort}
                <select aria-label="Sort by" className="absolute inset-0 w-full cursor-pointer opacity-0"
                  value={sort} onChange={event => setSort(event.target.value)}>
                  <option>Recent</option><option>Oldest</option><option>Title</option>
                </select>
              </label>
              {conversations
                ? <ReviewButton className="px-1" aria-pressed={openOnly} onClick={() => setOpenOnly(!openOnly)}>Open only</ReviewButton>
                : <ReviewButton className="grid place-items-center" onClick={() => setCompact(!compact)}
                    aria-label={compact ? 'Show gallery' : 'Compact list'} title={compact ? 'Show gallery' : 'Compact list'}>
                    {compact ? <LayoutGrid size={18} strokeWidth={1.6} /> : <Rows3 size={18} strokeWidth={1.6} />}
                  </ReviewButton>}
            </div>
          </div>
          {shown.length ? <ul className="m-0 grid list-none px-0" data-catalog={view}>
            {shown.map(item => 'id' in item
              ? <CanvasItem key={'board-' + item.id} board={item} gallery={view === 'gallery'} onDelete={setDeleting} />
              : <ArtifactItem key={item.review} item={item} view={view} onDelete={setDeleting} />)}
          </ul> : complete && <div className="py-12 text-center">
            <p role="status">{conversations && !discussions.length
              ? 'Reviews appear here after the first comment.'
              : 'No matching ' + (conversations ? 'reviews.' : 'artifacts.')}</p>
            {(query || openOnly) && <ReviewButton onClick={() => { setQuery(''); setOpenOnly(false) }}>Clear filters</ReviewButton>}
          </div>}
        </>}
      </main>
      {deleting && <DeleteResourceDialog resource={deleting} session={account?.session} onSessionEnded={account?.onSessionEnded}
        onCancel={() => setDeleting(undefined)} onDeleted={() => {
          if (deleting.kind === 'artifact') setReviewList(previous => 'items' in previous && previous.items ?
            { ...previous, items: previous.items.filter(item => item.review !== deleting.id) } : previous)
          else setBoardList(previous => 'items' in previous && previous.items ?
            { ...previous, items: previous.items.filter(item => item.id !== deleting.id) } : previous)
          setDeleting(undefined)
          void load()
        }} />}
    </div>
  )
}

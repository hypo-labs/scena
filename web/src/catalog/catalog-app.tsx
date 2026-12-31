import { requestId } from '../request-id'
import { Opening } from '../ui/opening'
import { labelOrganizations, managesOrganization, type LabeledOrganization } from '../access/organizations'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDownWideNarrow, Building2, ChevronDown, Filter, MessageCircle, Monitor, PanelsTopLeft, Plus, Rows3, Search, Server, UsersRound } from 'lucide-react'
import type { HostedAccount } from '../access/hosted-app'
import { isRecord } from '../preview/preview-protocol'
import { CanvasItem, validBoard, type BoardSummary } from './canvas-item'
import { HostedError, hostedWrite, loadOrganizations } from '../access/hosted-api'
import { homeHeaders, resourceHeaders } from '../local-access'
import { ArtifactItem, formatTime } from './artifact-item'
import { useCatalogSelection } from './catalog-selection'
import { CatalogMenu, catalogKey } from './catalog-menu'
import { Button, Icon, IconButton, PanelSearch } from '../ui/controls'
import { DeleteResourceDialog, type DeleteResource } from '../ui/delete-resource'
import { useNotifications } from '../notifications/use-notifications'
import { NotificationCenter } from '../notifications/notification-center'
import { CatalogHeader } from '../ui/review-theme'
import { ImportDialog, RenameDialog, type ImportPayload } from './catalog-dialogs'
import { validCatalogOrganization, type CatalogOrganization } from './catalog-organization'

export type ReviewSummary = {
  organization?: CatalogOrganization
  created_by_me?: boolean
  owner_name?: string
  canvas_id?: string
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
  return isRecord(value) && validCatalogOrganization(value.organization) && (value.latest_message == null || typeof value.latest_message === 'string') &&
    (value.created_by_me === undefined || typeof value.created_by_me === 'boolean') &&
    (value.canvas_id === undefined || typeof value.canvas_id === 'string') &&
    (value.owner_name === undefined || typeof value.owner_name === 'string') &&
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

type CanvasAttempt = { attempt: string, organization_id?: string }
type CanvasCreation =
  | { status: 'pending' | 'rejected' }
  | { status: 'unconfirmed', payload: CanvasAttempt, destination: string }

export function CatalogApp({ account }: { account?: HostedAccount }) {
  const local = document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'local'
  const notifications = useNotifications({ enabled: !!account || local, session: account?.session })
  const [boardList, setBoardList] = useState<CatalogList<BoardSummary>>({ status: 'loading' })
  const [deleting, setDeleting] = useState<DeleteResource>()
  const [renaming, setRenaming] = useState<DeleteResource>()
  const [importing, setImporting] = useState<{ name?: string, id?: string }>()
  const [organizations, setOrganizations] = useState<LabeledOrganization[]>()
  const [organization, setOrganization] = useState(() => {
    try { return localStorage.getItem('scena/catalog-organization:' + account?.session.user.id) ?? '' } catch { return '' }
  })
  const [organizationError, setOrganizationError] = useState(false)
  const [organizationFilter, setOrganizationFilter] = useState('')
  const [kind, setKind] = useState('All types')
  const [reviewList, setReviewList] = useState<CatalogList<ReviewSummary>>({ status: 'loading' })
  const [creation, setCreation] = useState<CanvasCreation>()
  const creating = useRef(false)
  const [retrying, setRetrying] = useState(false)
  const [tab, setTab] = useState<'all' | 'mine' | 'reviews'>('all')
  const conversations = tab === 'reviews'
  const [compact, setCompact] = useState(false)
  const [openOnly, setOpenOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('Recent')
  const authenticated = !!account
  const sessionEnded = useRef(account?.onSessionEnded)
  useLayoutEffect(() => { sessionEnded.current = account?.onSessionEnded }, [account?.onSessionEnded])
  const activeLoad = useRef<AbortController>(null)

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
    if (!authenticated) return
    const controller = new AbortController()
    void loadOrganizations(controller.signal).then(organizations => {
      if (controller.signal.aborted) return
      setOrganizations(labelOrganizations(organizations).filter(org => org.role !== null))
      setOrganizationError(false)
    }).catch(reason => {
      if (controller.signal.aborted) return
      if (reason instanceof HostedError && reason.status === 401) sessionEnded.current?.()
      else setOrganizationError(true)
    })
    return () => controller.abort()
  }, [authenticated])

  const destination = organizations?.find(org => org.id === organization) ?? organizations?.[0]
  const destinationName = account ? destination?.label ?? 'No organization' : local ? 'This computer' : location.host
  const canCreate = creation?.status !== 'pending' && (!account || !!destination) && (!local || !!homeHeaders().Authorization)
  const blocked = boardList.status === 'loading' || reviewList.status === 'loading' ||
    (boardList.status === 'denied' || boardList.status === 'failed' && !boardList.items) &&
    (reviewList.status === 'denied' || reviewList.status === 'failed' && !reviewList.items)

  async function write(path: string, payload: object, authorization = homeHeaders()) {
    const response = await (account ? hostedWrite(path, account.session, payload, 'POST', undefined, 60000) :
      fetch(path, { method: 'POST', headers: { ...authorization, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        referrerPolicy: 'same-origin', signal: AbortSignal.timeout(60000) }))
    if (response.status === 401 && account) account.onSessionEnded()
    if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
      throw new HostedError(response.status)
    }
    if (!response.ok) throw Error()
    return response
  }

  async function createBoard() {
    if (!canCreate || blocked || creating.current) return
    const retry = creation?.status === 'unconfirmed' ? creation : undefined
    const payload = retry?.payload ?? { attempt: requestId(), organization_id: destination?.id }
    creating.current = true
    setCreation({ status: 'pending' })
    try {
      const response = await write('/api/boards', { title: 'Untitled canvas', automatic_title: true, ...payload })
      const board: unknown = await response.json()
      if (!isRecord(board) || typeof board.id !== 'string' || !board.id) throw Error()
      location.assign('/boards/' + encodeURIComponent(board.id))
      setCreation(undefined)
    } catch (error) {
      setCreation(retry ?? (error instanceof HostedError ? { status: 'rejected' } :
        { status: 'unconfirmed', payload, destination: destinationName }))
    } finally {
      creating.current = false
    }
  }

  async function handleFile(payload: ImportPayload) {
    const response = await write('/api/publish', payload)
    const created: unknown = await response.json()
    if (!isRecord(created) || typeof created.review_id !== 'string' || !created.review_id) throw Error()
    setImporting(undefined)
    setTab('all')
    setSort('Recent')
    setKind('All types')
    setOrganizationFilter('')
    setQuery('')
    await load()
  }

  async function renameResource(title: string) {
    if (!renaming) return
    const collection = renaming.kind === 'canvas' ? 'boards' : 'reviews'
    await write('/api/' + collection + '/' + encodeURIComponent(renaming.id) + '/rename', { title }, resourceHeaders(renaming.kind, renaming.id))
    if (renaming.kind === 'artifact') setReviewList(previous => 'items' in previous && previous.items ?
      { ...previous, items: previous.items.map(item => item.review === renaming.id ? { ...item, title } : item) } : previous)
    else setBoardList(previous => 'items' in previous && previous.items ?
      { ...previous, items: previous.items.map(item => item.id === renaming.id ? { ...item, title } : item) } : previous)
    setRenaming(undefined)
    await load()
  }

  const reviews = 'items' in reviewList ? reviewList.items ?? [] : []
  const boards = 'items' in boardList ? boardList.items ?? [] : []
  const loading = reviewList.status === 'loading' || boardList.status === 'loading'
  const complete = reviewList.status === 'ready' && boardList.status === 'ready'
  const failed = reviewList.status === 'failed' || boardList.status === 'failed'
  const stale = (reviewList.status === 'failed' && reviews.length > 0) ||
    (boardList.status === 'failed' && boards.length > 0)
  // Resource summaries also identify organizations outside the user's memberships
  // when direct or inherited grants allow the user to view a resource.
  const filterOrganizations = new Map(organizations?.map(org => [org.id, org.name]))
  for (const item of [...reviews, ...boards]) {
    if (item.organization) filterOrganizations.set(item.organization.id, item.organization.name)
  }
  const organizationOptions = [...filterOrganizations].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]))
  const organizationNameCounts = new Map<string, number>()
  for (const name of filterOrganizations.values()) {
    organizationNameCounts.set(name, (organizationNameCounts.get(name) ?? 0) + 1)
  }
  const organizationLabel = (id: string, name: string) =>
    organizationNameCounts.get(name) === 1 ? name : `${name} (${id})`
  const organizationCounts = new Map<string, number>()
  const artifacts = [...reviews.filter(item => !item.canvas_id), ...boards]
  const mine = artifacts.filter(item => item.created_by_me)
  const discussions = [...reviews, ...boards].filter(item => (item.total_threads ?? 0) > 0)
  const tabResources = tab === 'mine' ? mine : conversations ? discussions : artifacts
  for (const item of tabResources) {
    if (item.organization) organizationCounts.set(item.organization.id, (organizationCounts.get(item.organization.id) ?? 0) + 1)
  }
  const filterName = organizationFilter ? filterOrganizations.get(organizationFilter) : undefined
  const filterLabel = !organizationFilter ? 'All organizations' : filterName === undefined ? 'Unavailable organization' : organizationLabel(organizationFilter, filterName)
  const matchesOrganization = (item: ReviewSummary | BoardSummary) =>
    !organizationFilter || item.organization?.id === organizationFilter
  const search = query.trim().toLocaleLowerCase()
  const shown = tabResources.filter(item =>
    matchesOrganization(item) &&
    (!conversations || !openOnly || (item.open_threads ?? 0) > 0) &&
    (conversations || kind === 'All types' || (kind === 'Canvas' ? 'id' in item : 'review' in item)) &&
    item.title.toLocaleLowerCase().includes(search))
  shown.sort((a, b) => b.updated_at.localeCompare(a.updated_at))
  if (sort === 'Title') shown.sort((a, b) => a.title.localeCompare(b.title))
  if (sort === 'Oldest') shown.reverse()
  const selection = useCatalogSelection(shown.filter(item =>
    ('id' in item ? boardList : reviewList).status === 'ready'), local, account, async deleted => {
    setReviewList(previous => 'items' in previous && previous.items ?
      { ...previous, items: previous.items.filter(item => !deleted.has(catalogKey(item))) } : previous)
    setBoardList(previous => 'items' in previous && previous.items ?
      { ...previous, items: previous.items.filter(item => !deleted.has(catalogKey(item))) } : previous)
    await load()
  }, JSON.stringify([tab, organizationFilter, conversations ? openOnly : kind, search, destination?.id]), new Set([
    ...(boardList.status === 'failed' ? ['canvas' as const] : []),
    ...(reviewList.status === 'failed' ? ['artifact' as const] : []),
  ]))
  if (account && loading) return <Opening />
  const view = conversations ? 'reviews' : compact ? 'list' : 'gallery'

  return (
    <div data-surface="home" className="catalog h-dvh overflow-y-auto">
      <CatalogHeader account={account} manager={organizations?.some(managesOrganization)} actions={<NotificationCenter notifications={notifications} />}>
        {account ? <label className="catalog-context catalog-picker" title={destinationName}>
          <UsersRound aria-hidden size={18} strokeWidth={1.65} />
          <span>{destinationName}</span>
          {organizations && organizations.length > 1 && <>
            <ChevronDown aria-hidden size={15} className="text-rust" />
            <select aria-label="Destination organization" value={destination?.id ?? ''} onChange={event => {
              setOrganization(event.target.value)
              try { localStorage.setItem('scena/catalog-organization:' + account.session.user.id, event.target.value) } catch {}
            }}>
              {organizations.map(org => <option key={org.id} value={org.id}>{org.label}</option>)}
            </select>
          </>}
        </label> : <span className="catalog-context">
          {local ? <Monitor aria-hidden size={18} strokeWidth={1.65} /> : <Server aria-hidden size={18} strokeWidth={1.65} />}
          <span>{destinationName}</span>
        </span>}
      </CatalogHeader>
      <main className="catalog-main">
        <header className="catalog-hero">
          <h1>Home</h1>
          <PanelSearch form className="catalog-search" label="Search by title" placeholder="Search by title"
            value={query} onChange={setQuery} />
          <div className="catalog-hero-actions">
            <Button variant="surface" size="form" className="catalog-btn max-[360px]:px-2" disabled={!canCreate || blocked} onClick={() => setImporting({ name: local ? undefined : destinationName, id: destination?.id })}>
              <Icon name="file" />Import HTML
            </Button>
            <Button variant="primary" size="form" className="catalog-btn max-[360px]:px-2"
              disabled={!canCreate || blocked || creation?.status === 'unconfirmed'}
              onClick={event => { if (event.detail < 2) void createBoard() }}>
              <Icon name={Plus} />New canvas
            </Button>
          </div>
        </header>
        <div className="catalog-nav">
          <div role="group" aria-label="Home view" className="catalog-tabs">
            <Button className="catalog-tab min-h-12" aria-pressed={tab === 'all'} onClick={() => setTab('all')}>
              All items <small>{loading ? '–' : artifacts.filter(matchesOrganization).length}</small>
            </Button>
            {account && <Button className="catalog-tab min-h-12" aria-pressed={tab === 'mine'} onClick={() => setTab('mine')}>
              My items <small>{loading ? '–' : mine.filter(matchesOrganization).length}</small>
            </Button>}
            <Button className="catalog-tab min-h-12" aria-pressed={conversations} onClick={() => setTab('reviews')}>
              With comments <small>{loading ? '–' : discussions.filter(matchesOrganization).length}</small>
            </Button>
          </div>
        </div>
        <div className="catalog-tools">
          <div className="catalog-tool-group catalog-filter-group">
            {account && <label className="catalog-picker catalog-organization-filter" data-active={!!organizationFilter} title={filterLabel}>
              <Icon name={Building2} />
              <span>{filterLabel}</span>
              <Icon name="down" />
              <select aria-label="Filter by organization" value={organizationFilter} onChange={event => setOrganizationFilter(event.target.value)}>
                <option value="">All organizations ({tabResources.length})</option>
                {organizationOptions.map(([id, name]) => <option key={id} value={id}>{organizationLabel(id, name)} ({organizationCounts.get(id) ?? 0})</option>)}
                {organizationFilter && !filterOrganizations.has(organizationFilter) &&
                  <option value={organizationFilter} disabled>Unavailable organization</option>}
              </select>
            </label>}
            {conversations ? <label className="catalog-check">
              <input type="checkbox" checked={openOnly} onChange={event => setOpenOnly(event.target.checked)} />Open only
            </label> : <label className="catalog-picker" data-active={kind !== 'All types'}>
              <Icon name={Filter} />{kind}<Icon name="down" />
              <select aria-label="Item type" value={kind} onChange={event => setKind(event.target.value)}>
                <option>All types</option><option>Canvas</option><option>HTML artifact</option>
              </select>
            </label>}
          </div>
          <div className="catalog-tool-group">
            <label className="catalog-picker catalog-sort" data-active={sort !== 'Recent'}>
              <Icon name={ArrowDownWideNarrow} /><span>{sort}</span><Icon name="down" />
              <select aria-label="Sort by" value={sort} onChange={event => setSort(event.target.value)}>
                <option>Recent</option><option>Oldest</option><option>Title</option>
              </select>
            </label>
            <div role="group" aria-label="Layout" className="catalog-layout">
              {!conversations && <>
                <IconButton icon="gallery" className="catalog-toggle" aria-pressed={!compact} label="Gallery view" title="Gallery view" onClick={() => setCompact(false)} />
                <IconButton icon={Rows3} className="catalog-toggle" aria-pressed={compact} label="List view" title="List view" onClick={() => setCompact(true)} />
                <span className="catalog-divider" />
              </>}
              {selection.toggle}
            </div>
          </div>
        </div>
        {selection.status}
        {local && !homeHeaders().Authorization && <p role="status">Open Scena Home from the desktop or run <code>scena --local</code> to create artifacts and canvases.</p>}
        {account && !destination && (organizationError ? <p role="alert">Could not load organizations. Refresh to try again.</p> :
          organizations && <p role="status">Join an organization to create a canvas or import HTML.</p>)}
        {account?.signOutError && <p role="alert">Could not sign out. Try again.</p>}
        {creation?.status === 'rejected' && <p role="alert" className="text-sm">Could not create the canvas. Try again.</p>}
        {creation?.status === 'unconfirmed' && <div className="catalog-failure">
          <p role="alert" className="[overflow-wrap:anywhere]">Canvas creation unconfirmed in {creation.destination}. Retry to open the canvas without creating a duplicate.</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setCreation(undefined)}>Dismiss</Button>
            <Button variant="primary" disabled={!canCreate || blocked} onClick={() => void createBoard()}>Retry canvas</Button>
          </div>
        </div>}
        {(failed || reviewList.status === 'denied' || boardList.status === 'denied') &&
          <div className="catalog-failure">
            <div role="status">
              {reviewList.status === 'denied' && <p>You don’t have access to HTML artifacts.</p>}
              {boardList.status === 'denied' && <p>You don’t have access to canvases.</p>}
              {reviewList.status === 'failed' && <p>Could not load HTML artifacts.</p>}
              {boardList.status === 'failed' && <p>Could not load canvases.</p>}
              {stale && <p className="text-muted">Some results may be out of date.</p>}
            </div>
            {failed && <Button disabled={retrying} onClick={() => {
              setRetrying(true)
              void load().finally(() => setRetrying(false))
            }}>{retrying ? 'Retrying…' : 'Try again'}</Button>}
          </div>}
        {loading && <>
          <p role="status" className="text-muted">Loading items…</p>
          {!shown.length && <div className="catalog-grid grid" data-catalog="gallery" aria-hidden>
            {[0, 1, 2].map(index => <div className="catalog-skeleton" key={index}><span /></div>)}
          </div>}
        </>}
        {shown.length > 0 && <CatalogMenu items={shown} local={local} onDelete={setDeleting} onRename={setRenaming}>
          <ul className="catalog-grid m-0 grid list-none px-0" data-catalog={view} {...selection.grid}>
            {shown.map(item => selection.card(item, 'id' in item
              ? <CanvasItem board={item} reviews={conversations} time={formatTime(item.updated_at)} />
              : <ArtifactItem item={item} view={view} time={formatTime(item.updated_at)} />))}
          </ul>
        </CatalogMenu>}
        {complete && !shown.length && <section className="catalog-empty">
          {organizationFilter || query.trim() || !conversations && kind !== 'All types' || conversations && openOnly ? <>
            <Search aria-hidden size={24} strokeWidth={1.5} />
            <h2>No matching items.</h2>
            <p>Try another title or clear the filters.</p>
            <Button variant="surface" size="form" className="catalog-btn max-[360px]:px-2" onClick={() => { setQuery(''); setOpenOnly(false); setKind('All types'); setOrganizationFilter('') }}>Clear filters</Button>
          </> : conversations ? <>
            <MessageCircle aria-hidden size={24} strokeWidth={1.5} />
            <h2>No comments yet</h2>
            <p>HTML artifacts and canvases appear here after the first comment.</p>
          </> : <>
            <PanelsTopLeft aria-hidden size={24} strokeWidth={1.5} />
            <h2>No items yet</h2>
            <p>Start a canvas or import an HTML file.</p>
          </>}
        </section>}
      </main>
      {selection.dock}
      {selection.dialog}
      {importing && <ImportDialog destination={importing.name} organizationId={importing.id} onImport={handleFile} onCancel={() => setImporting(undefined)} />}
      {renaming && <RenameDialog resource={renaming} onRename={renameResource} onCancel={() => setRenaming(undefined)} />}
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

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { ArrowDownWideNarrow, LayoutGrid, Plus, Rows3, Search } from 'lucide-react'
import type { HostedAccount } from '../access/hosted-app'
import { isRecord } from '../preview/preview-protocol'
import { ArtifactItem } from './artifact-item'
import { IconButton, ReviewButton } from '../ui/review-controls'
import { CatalogHeader, useReviewTheme } from '../ui/review-theme'

export type ReviewSummary = {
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
    typeof value.review === 'string' && typeof value.title === 'string' &&
    typeof value.revision === 'string' && typeof value.version === 'number' &&
    typeof value.open_threads === 'number' && typeof value.total_threads === 'number' &&
    typeof value.updated_at === 'string'
}

export function CatalogApp({ account }: { account?: HostedAccount }) {
  const { theme, choose } = useReviewTheme()
  const [reviews, setReviews] = useState<ReviewSummary[]>()
  const [error, setError] = useState('')
  const [publishError, setPublishError] = useState('')
  const [publishing, setPublishing] = useState(false)
  const [conversations, setConversations] = useState(false)
  const [compact, setCompact] = useState(false)
  const [openOnly, setOpenOnly] = useState(false)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('Recent')
  const authenticated = !!account
  const sessionEnded = useEffectEvent(() => account?.onSessionEnded())
  const fileInput = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/reviews', { signal: AbortSignal.timeout(5000) })
      if (authenticated && response.status === 401) {
        setReviews(undefined)
        sessionEnded()
        return
      }
      if (!response.ok) throw Error(`HTTP ${response.status}`)
      const data: unknown = await response.json()
      if (!Array.isArray(data) || !data.every(validReviewSummary)) throw Error('Failed to load reviews')
      setReviews(data)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load reviews')
    }
  }, [authenticated])

  useEffect(() => {
    void load()
    const reload = () => { if (document.visibilityState === 'visible') void load() }
    const timer = window.setInterval(reload, 5000)
    document.addEventListener('visibilitychange', reload)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [load])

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

  const discussions = reviews?.filter(item => item.total_threads > 0)
  const search = query.trim().toLocaleLowerCase()
  const shown = (conversations ? discussions : reviews)?.filter(item =>
    (!conversations || !openOnly || item.open_threads > 0) && item.title.toLocaleLowerCase().includes(search)) ?? []
  if (sort === 'Title') shown.sort((a, b) => a.title.localeCompare(b.title))
  if (sort === 'Oldest') shown.reverse()
  const view = conversations ? 'reviews' : compact ? 'list' : 'gallery'

  return (
    <div className="catalog h-dvh overflow-y-auto">
      <CatalogHeader account={account}>
        {!account && <>
          <input ref={fileInput} type="file" accept=".html,.htm,text/html" className="hidden"
            onChange={event => void handleFile(event.target.files?.[0])} />
          <ReviewButton disabled={publishing} aria-label="Publish HTML" title="Publish HTML"
            className="grid place-items-center" onClick={() => fileInput.current?.click()}>
            <Plus size={19} strokeWidth={1.6} />
          </ReviewButton>
          <IconButton icon={theme === 'dark' ? 'sun' : 'moon'}
            label={theme === 'dark' ? 'Light controls' : 'Dark controls'}
            onClick={() => choose(theme === 'dark' ? 'light' : 'dark')} />
        </>}
      </CatalogHeader>
      <main className="mx-auto max-w-[1240px] px-5 pt-6 pb-20 sm:px-8 sm:pt-10 lg:px-12">
        <header className="mb-3 flex flex-col gap-5 sm:mb-6 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="m-0 font-heading text-[2.625rem] leading-[1.06] font-[495] tracking-[-.038em] sm:text-[3.5rem]">
            {authenticated ? 'Your' : 'Private'} <em className="font-[445] text-[var(--margin-rust)]">
              {conversations ? 'reviews' : 'artifacts'}
            </em>
          </h1>
          {!!reviews?.length && <label className="catalog-search flex h-11 w-full items-center gap-2.5 rounded-full border border-solid border-border px-4 sm:max-w-[275px]">
            <Search aria-hidden="true" size={18} strokeWidth={1.6} className="shrink-0 text-muted" />
            <input type="search" aria-label="Search by title" placeholder="Search by title"
              value={query} onChange={event => setQuery(event.target.value)} />
          </label>}
        </header>
        {account?.signOutError && <p role="alert">Could not sign out. Try again.</p>}
        {publishError && <p role="alert" className="text-sm text-accent">{publishError}</p>}
        {error && <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-accent">
          {reviews ? error : 'Could not load artifacts.'}
          <ReviewButton onClick={() => void load()}>Try again</ReviewButton>
        </div>}
        {!reviews && !error && <p role="status" className="text-muted">Loading artifacts…</p>}
        {reviews && reviews.length === 0 && <section className="py-16 text-center">
          <h2 className="review-heading">{authenticated ? 'No artifacts available' : 'No artifacts published yet'}</h2>
          {authenticated ? <p>Open a shared link to request access.</p> : <>
            <ReviewButton primary disabled={publishing} onClick={() => fileInput.current?.click()}>
              {publishing ? 'Publishing…' : 'Publish HTML'}
            </ReviewButton>
            <p>Or publish a standalone HTML file from your workspace.</p>
            <code className="text-sm [overflow-wrap:anywhere]">scena publish ./artifact.html --remote {location.origin}</code>
          </>}
        </section>}
        {!!reviews?.length && <>
          <div className="catalog-tools flex flex-wrap items-center justify-between border-0 border-b border-solid border-border">
            <div role="group" aria-label="Catalog view" className="flex gap-3 sm:gap-6">
              <ReviewButton className="catalog-tab" aria-pressed={!conversations} onClick={() => setConversations(false)}>
                Artifacts <span>{reviews.length}</span>
              </ReviewButton>
              <ReviewButton className="catalog-tab" aria-pressed={conversations} onClick={() => setConversations(true)}>
                Reviews <span>{discussions?.length}</span>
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
            {shown.map(item => <ArtifactItem key={item.review} item={item} view={view} />)}
          </ul> : <div className="py-12 text-center">
            <p role="status">{conversations && !discussions?.length
              ? 'Reviews appear here after the first comment.'
              : 'No matching ' + (conversations ? 'reviews.' : 'artifacts.')}</p>
            {(query || openOnly) && <ReviewButton onClick={() => { setQuery(''); setOpenOnly(false) }}>Clear filters</ReviewButton>}
          </div>}
        </>}
      </main>
    </div>
  )
}

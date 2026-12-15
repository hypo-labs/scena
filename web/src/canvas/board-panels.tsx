import { useEffect, useId, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { isRecord } from '../preview/preview-protocol'
import { composerActions, composerField } from '../threads/comment-composer'
import { ConversationMessage, DeleteConfirmation, MessageActions, ResolutionStatus, drawerClass, drawerScroll, InboxItems } from '../threads/thread-panel'
import type { Filter } from '../threads/thread-panel'
import { Icon, IconButton, PanelSearch, ReviewButton } from '../ui/review-controls'
import type { Board, CanvasObject } from './model'
import { linkedConversation, useAgentReceipts } from './send-to-agent'
import type { Thread } from '../review/use-review'

export type ReviewChoice = { review: string, title: string }

export function ArtifactPicker({ onAttach, onClose }: { onAttach: (review: ReviewChoice) => void, onClose: () => void }) {
  const [reviews, setReviews] = useState<ReviewChoice[]>()
  const [query, setQuery] = useState('')
  const [error, setError] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetch('/api/reviews', { cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) })
        if (!response.ok) throw Error('Could not load artifacts')
        const data: unknown = await response.json()
        if (!Array.isArray(data)) throw Error('Could not load artifacts')
        setReviews(data.flatMap(row => isRecord(row) && typeof row.review === 'string' && typeof row.title === 'string'
          ? [{ review: row.review, title: row.title }] : []))
      } catch {
        if (!controller.signal.aborted) setError(true)
      }
    })()
    return () => controller.abort()
  }, [])
  const matches = reviews?.filter(review => review.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <section className={drawerClass + ' canvas-picker'} aria-label="Add an artifact"
    onKeyDown={event => closeOnEscape(event, onClose)}>
    <header className="flex min-h-10 touch:min-h-12 items-center gap-0.5 ps-[var(--drawer-gutter)] pe-1">
      <h2 className="inbox-heading m-0 flex-1">Add an artifact</h2>
      <IconButton icon="close" label="Close artifact picker" onClick={onClose} />
    </header>
    <div className="px-[var(--drawer-gutter)]">
      <PanelSearch autoFocus label="Search artifacts" value={query} onChange={setQuery} />
    </div>
    <div className={drawerScroll + ' text-muted'}>
      {error ? <p role="alert" className="text-[var(--margin-rust)]">Could not load artifacts. Reopen this panel to try again.</p> :
        !reviews ? <p role="status">Loading artifacts…</p> :
          !reviews.length ? <p>Open or publish an HTML artifact in Scena first.</p> :
            !matches?.length ? <p>No matching artifacts.</p> :
              <ul className="m-0 list-none p-0">{matches.map(review => <li key={review.review}>
                <ReviewButton className="flex w-full items-center gap-2 text-left text-sm" onClick={() => onAttach(review)}>
                  <Icon name="file" /><span className="line-clamp-2">{review.title}</span>
                </ReviewButton>
              </li>)}</ul>}
    </div>
  </section>
}

export type ThreadTarget = { x: number, y: number, anchor?: string, revision?: string, label?: string }

function closeOnEscape(event: KeyboardEvent, close: () => void) {
  if (event.key !== 'Escape' || event.defaultPrevented) return
  event.preventDefault()
  close()
}

export type ReviewInboxThread = { artifact: string, title: string, thread: Thread }

export function useInboxFilters() {
  const [filter, setFilter] = useState<Filter>('open')
  const [query, setQuery] = useState('')
  const [agentsOnly, setAgentsOnly] = useState(false)
  return { filter, setFilter, query, setQuery, agentsOnly, setAgentsOnly }
}

export function CanvasInbox({ filters, board, threads, reviewThreads, onOpen, onOpenReview, onClose }: {
  filters: ReturnType<typeof useInboxFilters>
  board: Board
  threads: CanvasObject[]
  reviewThreads: ReviewInboxThread[]
  onOpen: (thread: CanvasObject) => void
  onOpenReview: (artifact: string, thread: string) => void
  onClose: () => void
}) {
  const { filter, setFilter, query, setQuery, agentsOnly, setAgentsOnly } = filters
  const { receipts, error } = useAgentReceipts(board.id, agentsOnly)
  const requested = new Set(receipts?.flatMap(receipt => {
    const link = linkedConversation(receipt, board.objects)
    return link ? [link.thread ? 'review:' + link.thread : link.object.id] : []
  }))
  const rows = [
    ...threads.map(thread => ({ item: { kind: 'canvas' as const, thread }, id: thread.id,
      filter: thread.resolved ? 'resolved' as const : 'open' as const, body: thread.messages?.[0]?.deleted ? 'Message deleted' : thread.messages?.[0]?.text ?? 'Thread',
      context: thread.messages?.slice(1).map(message => message.text) ?? [],
    })),
    ...reviewThreads.map(({ artifact, title, thread }) => ({ item: { kind: 'review' as const, artifact, thread },
      id: 'review:' + thread.thread, filter: thread.lifecycle, body: thread.deleted ? 'Message deleted' : thread.body, source: title,
      context: [title, thread.original_target.label, thread.original_target.quote, ...thread.replies.map(reply => reply.body)],
    })),
  ].filter(row => {
    if (!agentsOnly || requested.has(row.id)) return true
    const { item } = row
    return item.kind === 'canvas' ? item.thread.messages?.some(message => message.agent)
      : item.thread.actor?.role === 'agent' || item.thread.replies.some(reply => reply.actor?.role === 'agent')
  })
  type InboxItem = typeof rows[number]['item']
  return <dialog open role="complementary" aria-label="Canvas inbox" className={drawerClass + ' canvas-discussion'}
    onKeyDown={event => closeOnEscape(event, onClose)}>
    <header className="flex min-h-10 touch:min-h-12 items-center gap-0.5 ps-[var(--drawer-gutter)] pe-1">
      <h2 className="inbox-heading m-0 flex-1">Canvas inbox</h2>
      <IconButton icon="agent" label="Filter by agent" title="Threads sent to or answered by an agent"
        aria-pressed={agentsOnly} className={agentsOnly ? 'bg-active' : ''} onClick={() => setAgentsOnly(value => !value)}>
        Agent
      </IconButton>
      <IconButton icon="close" label="Close threads" onClick={onClose} />
    </header>
    {agentsOnly && error && <small role="status" className="px-[var(--drawer-gutter)] text-muted">Could not refresh agent requests.</small>}
    <InboxItems<InboxItem> filter={filter} query={query} onFilter={setFilter} onQuery={setQuery} rows={rows}
      onOpen={item => {
        if (item.kind === 'review') onOpenReview(item.artifact, item.thread.thread)
        else onOpen(item.thread)
      }} />
  </dialog>
}

export function ThreadPanel({ thread, target, canComment, staleRevision, draft, onDraft, onClose, onPost, onResolve,
  onCombine, onSend, agentRequest, onBack, number, rights, onDelete }: {
  rights?: { thread: boolean, messages: number[] }
  onDelete: (index: number | null) => void
  thread?: CanvasObject
  target?: ThreadTarget
  canComment: boolean
  staleRevision: boolean
  draft: string
  onDraft: (text: string) => void
  onClose: () => void
  onPost: (text: string) => void
  onResolve: () => void
  onCombine?: () => void
  onSend?: (thread: CanvasObject, opener: HTMLButtonElement) => void
  agentRequest?: ReactNode
  onBack?: () => void
  number?: number
}) {
  const fieldId = useId()
  const [confirm, setConfirm] = useState<string>()
  const snapshot = JSON.stringify(thread?.messages)
  const cancel = () => setConfirm(undefined)
  if (rights?.thread && confirm && confirm === snapshot) {
    return <dialog open data-page="delete" role="complementary" aria-label="Delete thread"
      className={drawerClass + ' canvas-discussion'} onKeyDown={event => closeOnEscape(event, cancel)}>
      <header className="flex min-h-10 touch:min-h-12 items-center px-[var(--drawer-gutter)]">
        <h2 className="inbox-heading m-0">Delete thread?</h2>
      </header>
      <DeleteConfirmation page="delete" count={thread?.messages?.length ?? 0} pending={false}
        onCancel={cancel} onConfirm={() => onDelete(null)} />
    </dialog>
  }
  const title = thread ? 'Canvas thread' + (number ? ' #' + number : '') : 'Canvas comment'
  const statusControl = thread?.resolved ? 'Reopen' : 'Resolve'
  return <dialog open role="complementary" className={drawerClass + ' canvas-discussion'} aria-label={title}
    onKeyDown={event => closeOnEscape(event, onClose)}>
    <header className="flex min-h-10 touch:min-h-12 items-center gap-0.5 ps-[var(--drawer-gutter)] pe-1">
      {onBack && <IconButton icon="left" label="Back to canvas inbox" onClick={onBack} />}
      {thread ? <span className="flex-1" /> : <h2 className="inbox-heading m-0 flex-1">{title}</h2>}
      {thread && onSend && <IconButton icon="send" label="Send to agent" title="Send to agent"
        aria-expanded={!!agentRequest} onClick={event => onSend(thread, event.currentTarget)} />}
      {thread && canComment && <IconButton icon={thread.resolved ? 'reopen' : 'check'}
        label={statusControl} title={statusControl} onClick={onResolve} />}
      {rights?.thread && <MessageActions wholeThread pending={false} onDelete={() => setConfirm(snapshot)} />}
      <IconButton icon="close" label="Close thread" onClick={onClose} />
    </header>
    {thread && <h2 className="inbox-heading m-0 px-[var(--drawer-gutter)]">{title}</h2>}
    {(target?.label || thread) && <div className={drawerScroll}>
      {target?.label && <div className="review-attachment flex items-center gap-2 rounded-control border px-3 py-2">
        <span className="text-muted"><Icon name="file" /></span><span>{target.label}</span>
      </div>}
      {staleRevision && <p className="my-1 text-xs text-muted">Started on an earlier artifact revision.</p>}
      {thread && <ResolutionStatus resolved={!!thread.resolved} />}
      {!!thread?.messages?.length && <article aria-label="Conversation" className="mb-2 grid gap-3">
        {thread.messages.map((message, index) => <ConversationMessage key={message.id ?? index}
          body={message.text} deleted={message.deleted} reply={index > 0}
          actor={{ role: message.agent ? 'agent' : 'reviewer', name: message.name }}
          actions={canComment && !message.deleted && rights?.messages.includes(index) &&
            <MessageActions pending={false} reply={index > 0} onDelete={() => onDelete(index)} />} />)}
      </article>}
    </div>}
    {agentRequest ?? (canComment && (thread?.messages?.length ?? 0) < 256 && <form className="shrink-0 space-y-2 border-0 border-t border-solid border-border px-[var(--drawer-gutter)] pt-3 pb-4"
      onSubmit={event => {
      event.preventDefault()
      const text = draft.trim()
      if (text) onPost(text)
    }}>
      <label htmlFor={fieldId} className="block text-[.8125rem] font-semibold">{thread ? 'Reply' : 'Comment'}</label>
      <textarea autoFocus={!!target} id={fieldId} value={draft} maxLength={1000} rows={2}
        className={composerField + ' h-[68px] min-h-[68px] max-h-[130px] resize-y phone:min-h-[98px]'}
        placeholder={thread ? 'Add a reply…' : 'What should change?'}
        onChange={event => onDraft(event.target.value)} />
      <div className={composerActions}>
        {onCombine && <label className="canvas-discuss-option me-auto">
          <input type="checkbox" checked={false} onChange={onCombine} />
          Also send to agent
        </label>}
        <ReviewButton type="submit" primary disabled={!draft.trim()}>{thread ? 'Post reply' : 'Post comment'}</ReviewButton>
      </div>
    </form>)}
  </dialog>
}

import { Menu } from '@base-ui/react/menu'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from 'react'
import { isRecord } from '../preview/preview-protocol'
import { ConversationMessage, drawerClass, drawerScroll, InboxItems } from '../threads/thread-panel'
import type { Filter } from '../threads/thread-panel'
import { buttonClass, Icon, IconButton, PanelSearch, ReviewButton } from '../ui/review-controls'
import { menuItem, menuPopup } from '../ui/menu'
import { validBoardId } from './model'
import type { Board, CanvasObject } from './model'
import { receiptsForThread, RequestProgress, UnlinkedRequests } from './send-to-agent'
import type { useAgentReceipts } from './send-to-agent'
import type { Thread } from '../review/use-review'

export type CardChoice = { kind: 'artifact', review: string, title: string, requiresManagement?: boolean } | { kind: 'canvas', board: string, title: string }

export function ArtifactPicker({ board, authenticated, contained, onAttach, onClose }: {
  board: string, authenticated: boolean, contained: ReadonlySet<string>, onAttach: (choice: CardChoice) => void, onClose: () => void
}) {
  const [canvases, setCanvases] = useState(false)
  const [choices, setChoices] = useState<CardChoice[]>()
  const label = canvases ? 'canvases' : 'artifacts'
  const title = canvases ? 'Add a canvas' : 'Add an artifact'
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState(false)
  function switchList(next: boolean) {
    if (next === canvases) return
    setChoices(undefined)
    setError(false)
    setQuery('')
    setCanvases(next)
  }
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetch(canvases ? '/api/boards' : '/api/reviews', { cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) })
        if (!response.ok) throw Error()
        const data: unknown = await response.json()
        if (!Array.isArray(data)) throw Error()
        if (controller.signal.aborted) return
        setChoices(data.flatMap<CardChoice>(row => {
          if (!isRecord(row) || typeof row.title !== 'string') return []
          if (canvases) return validBoardId(row.id) && row.id !== board
            ? [{ kind: 'canvas', board: row.id, title: row.title }] : []
          return typeof row.review === 'string' ? [{ kind: 'artifact', review: row.review, title: row.title, requiresManagement: authenticated && row.can_delete === false }] : []
        }))
      } catch {
        if (!controller.signal.aborted) setError(true)
      }
    })()
    return () => controller.abort()
  }, [attempt, board, canvases, authenticated])
  const matches = choices?.filter(choice => choice.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <section className={drawerClass + ' canvas-picker'} aria-label={title}
    onKeyDown={event => closeOnEscape(event, onClose)}>
    <header className="flex min-h-10 touch:min-h-12 items-center gap-0.5 ps-[var(--drawer-gutter)] pe-1">
      <h2 className="inbox-heading m-0 flex-1">{title}</h2>
      <IconButton icon="close" label="Close artifact picker" onClick={onClose} />
    </header>
    <div className="px-[var(--drawer-gutter)]">
      <div className="mb-2 flex gap-3 border-b border-border">
        <ReviewButton className="inbox-filter" aria-pressed={!canvases} onClick={() => switchList(false)}>Artifacts</ReviewButton>
        <ReviewButton className="inbox-filter" aria-pressed={canvases} onClick={() => switchList(true)}>Canvases</ReviewButton>
      </div>
      {authenticated && !canvases && <p className="mb-2 text-xs text-muted">
        Adding a new artifact lets current and future canvas members open it. Canvas Commenters and Editors can also comment on it.
      </p>}
      <PanelSearch ref={search} autoFocus label={'Search ' + label} value={query} onChange={setQuery} />
    </div>
    <div className={drawerScroll + ' text-muted'}>
      {error ? <>
        <p role="alert" className="text-[var(--margin-rust)]">Could not load {label}.</p>
        <ReviewButton onClick={() => {
          search.current?.focus()
          setError(false)
          setAttempt(value => value + 1)
        }}>Try again</ReviewButton>
      </> :
        !choices ? <p role="status">Loading {label}…</p> :
          !choices.length ? <p>{canvases ? 'No other canvases available.' : 'Open or publish an HTML artifact in Scena first.'}</p> :
            !matches?.length ? <p>No matching {label}.</p> :
              <ul className="m-0 list-none p-0">{matches.map(choice => <li key={choice.kind === 'canvas' ? choice.board : choice.review}>
                <ReviewButton className="flex w-full items-center gap-2 text-left text-sm"
                  disabled={choice.kind === 'artifact' && choice.requiresManagement && !contained.has(choice.review)} onClick={() => onAttach(choice)}>
                  <Icon name={choice.kind === 'canvas' ? 'gallery' : 'file'} />
                  <span><span className="line-clamp-2">{choice.title}</span>
                    {choice.kind === 'artifact' && choice.requiresManagement && !contained.has(choice.review) &&
                      <span className="block text-xs text-muted">Manage access required</span>}</span>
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

export function CanvasInbox({ filters, board, threads, reviewThreads, agentReceipts, onOpen, onOpenReview, onClose }: {
  filters: ReturnType<typeof useInboxFilters>
  board: Board
  threads: CanvasObject[]
  reviewThreads: ReviewInboxThread[]
  agentReceipts: ReturnType<typeof useAgentReceipts>
  onOpen: (thread: CanvasObject) => void
  onOpenReview: (artifact: string, thread: string) => void
  onClose: () => void
}) {
  const { filter, setFilter, query, setQuery, agentsOnly, setAgentsOnly } = filters
  const { receipts, canRead, needsLauncher, error } = agentReceipts
  const reviewIds = new Map(board.objects.map(object => [object.id, object.review]))
  const linked = new Set<string>()
  const rows = [
    ...threads.map(thread => ({ item: { kind: 'canvas' as const, thread }, id: thread.id,
      filter: thread.resolved ? 'resolved' as const : 'open' as const, body: thread.messages?.[0]?.deleted ? 'Message deleted' : thread.messages?.[0]?.text ?? 'Thread',
      context: [], replies: thread.messages?.slice(1).map(message => message.text) ?? [],
    })),
    ...reviewThreads.map(({ artifact, title, thread }) => ({ item: { kind: 'review' as const, artifact, thread },
      id: 'review:' + thread.thread, filter: thread.lifecycle, body: thread.deleted ? 'Message deleted' : thread.body, source: title,
      context: [title, thread.original_target.label, thread.original_target.quote], replies: thread.replies.map(reply => reply.body),
    })),
  ].flatMap(row => {
    if (!agentsOnly) return [row]
    const { item } = row
    const review = item.kind === 'review' ? reviewIds.get(item.artifact) : undefined
    const requests = item.kind === 'canvas' ? receiptsForThread(receipts, { canvasThread: item.thread.id })
      : review ? receiptsForThread(receipts, { review, thread: item.thread.thread }) : []
    for (const request of requests) linked.add(request.id)
    const latest = requests[0]
    const agentMessage = item.kind === 'canvas' ? item.thread.messages?.some(message => message.agent)
      : item.thread.actor?.role === 'agent' || item.thread.replies.some(reply => reply.actor?.role === 'agent')
    if (!latest && !agentMessage) return []
    return [{ ...row, detail: <span className="mt-1 flex h-4 items-center gap-2 text-xs text-muted">
      {latest && <RequestProgress receipt={latest} />}
    </span> }]
  })
  type InboxItem = typeof rows[number]['item']
  const unlinked = agentsOnly ? receipts?.filter(receipt => !linked.has(receipt.id)) ?? [] : []
  return <dialog open role="complementary" aria-label="Canvas inbox" className={drawerClass + ' canvas-discussion'}
    onKeyDown={event => closeOnEscape(event, onClose)}>
    <header className="flex min-h-10 touch:min-h-12 items-center gap-0.5 ps-[var(--drawer-gutter)] pe-1">
      <h2 className="inbox-heading m-0 flex-1">Canvas inbox</h2>
      <IconButton icon="agent" label="Filter by agent" title="Agent threads and requests"
        aria-pressed={agentsOnly} className={agentsOnly ? 'bg-active' : ''} onClick={() => setAgentsOnly(value => !value)}>
        Agent
      </IconButton>
      <IconButton icon="close" label="Close threads" onClick={onClose} />
    </header>
    <InboxItems<InboxItem> filter={filter} query={query} onFilter={setFilter} onQuery={setQuery} rows={rows}
      onOpen={item => {
        if (item.kind === 'review') onOpenReview(item.artifact, item.thread.thread)
        else onOpen(item.thread)
      }}>
      {agentsOnly && canRead && (needsLauncher ? <p className="my-2 text-muted">Open with <code>scena canvas open {board.id} --local</code> to view your requests.</p>
        : error ? <p role="status" className="my-2 text-muted">Could not refresh agent requests. Retrying…</p>
          : !receipts && <p role="status" className="my-2 text-muted">Loading agent requests…</p>)}
      <UnlinkedRequests board={board.id} receipts={unlinked} />
    </InboxItems>
  </dialog>
}

function CanvasActions({ label, onSend, onDelete, triggerRef }: {
  label: string, onSend?: (opener: HTMLButtonElement) => void, onDelete?: (opener: HTMLButtonElement) => void,
  triggerRef?: RefObject<HTMLButtonElement | null>
}) {
  const localTrigger = useRef<HTMLButtonElement>(null)
  const trigger = triggerRef ?? localTrigger
  return <Menu.Root>
    <Menu.Trigger ref={trigger} className={buttonClass + ' canvas-thread-menu inline-flex items-center justify-center px-0'} aria-label={label}>
      <Icon name="more" />
    </Menu.Trigger>
    <Menu.Portal>
      <Menu.Positioner data-ui side="bottom" sideOffset={3} align="end" className="z-20">
        <Menu.Popup className={menuPopup}>
          {onSend && <Menu.Item className={menuItem} onClick={() => trigger.current && onSend(trigger.current)}>
            Send conversation to agent…
          </Menu.Item>}
          {onDelete && <Menu.Item className={menuItem + ' text-[var(--margin-rust)]'}
            onClick={() => trigger.current && onDelete(trigger.current)}>
            {label === 'Thread actions' ? 'Delete thread…' : 'Delete message…'}
          </Menu.Item>}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

export function ThreadPanel({ thread, target, canComment, staleRevision, onClose, onResolve,
  composer, onSend, agentRequest, requestStatus, aboveSpace, onBack, number, rights, onDelete }: {
  rights?: { thread: boolean, messages: number[] }
  onDelete: (index: number | null) => void
  thread?: CanvasObject
  target?: ThreadTarget
  canComment: boolean
  staleRevision: boolean
  onClose: () => void
  onResolve: () => void
  composer?: ReactNode
  onSend?: (thread: CanvasObject, opener: HTMLButtonElement) => void
  agentRequest?: ReactNode
  requestStatus?: ReactNode
  aboveSpace?: number
  onBack?: () => void
  number?: number
}) {
  const [confirm, setConfirm] = useState<{ index: number | null, snapshot: string, opener: HTMLButtonElement }>()
  const heading = useRef<HTMLHeadingElement>(null)
  const confirmationHeading = useRef<HTMLHeadingElement>(null)
  const threadActions = useRef<HTMLButtonElement>(null)
  const forwarding = !!agentRequest
  const wasForwarding = useRef(forwarding)
  const snapshot = JSON.stringify(thread?.messages ?? [])
  const deleting = confirm && confirm.snapshot === snapshot && (confirm.index === null ? rights?.thread :
    canComment && rights?.messages.includes(confirm.index) && !thread?.messages?.[confirm.index]?.deleted) ? confirm : undefined
  useLayoutEffect(() => {
    if (deleting) confirmationHeading.current?.focus({ preventScroll: true })
  }, [deleting])
  useLayoutEffect(() => {
    if (wasForwarding.current && !forwarding) (threadActions.current ?? heading.current)?.focus({ preventScroll: true })
    wasForwarding.current = forwarding
  }, [forwarding])
  function cancel() {
    const opener = confirm?.opener
    setConfirm(undefined)
    requestAnimationFrame(() => {
      if (opener?.isConnected) opener.focus({ preventScroll: true })
      else heading.current?.focus({ preventScroll: true })
    })
  }
  const title = thread ? 'Thread' + (number ? ' #' + number : '') : 'Canvas comment'
  const panelLabel = deleting ? deleting.index === null ? 'Delete thread' : 'Delete message' : thread ? 'Canvas thread' + (number ? ' #' + number : '') : title
  const hidden = !!agentRequest || !!deleting
  const deleteLabel = deleting?.index === null ? 'Delete thread' : 'Delete message'
  return <dialog open role="complementary" className={drawerClass + ' canvas-discussion'}
    aria-label={panelLabel}
    data-above={aboveSpace !== undefined || undefined} style={aboveSpace === undefined ? undefined : {
      '--comment-area-space': aboveSpace + 'px',
    } as CSSProperties}
    onKeyDown={event => closeOnEscape(event, deleting ? cancel : onClose)}>
    <header className={hidden ? 'hidden' : thread ? 'canvas-thread-header' : 'flex min-h-10 touch:min-h-12 items-center gap-0.5 ps-[var(--drawer-gutter)] pe-1'}>
      {onBack && <IconButton icon="left" label="Back to canvas inbox" onClick={onBack} />}
      <div className="min-w-0 flex-1">
        <h2 ref={heading} tabIndex={-1} className={thread ? 'canvas-thread-heading m-0' : 'inbox-heading m-0'}>{title}</h2>
        {thread?.resolved && <span role="status" className="block text-xs text-muted">Resolved</span>}
      </div>
      {thread && canComment && <ReviewButton onClick={onResolve}>{thread.resolved ? 'Reopen' : 'Resolve'}</ReviewButton>}
      {thread && (onSend || rights?.thread) && <CanvasActions triggerRef={threadActions} label="Thread actions"
        onSend={onSend && (opener => onSend(thread, opener))}
        onDelete={rights?.thread ? opener => setConfirm({ index: null, snapshot, opener }) : undefined} />}
      <IconButton icon="close" label="Close thread" onClick={onClose} />
    </header>
    {(target?.label || thread) && <div className={hidden ? 'hidden' : drawerScroll + (thread ? ' canvas-thread-content' : '')}>
      {target?.label && <div className="review-attachment flex items-center gap-2 rounded-control border px-3 py-2">
        <span className="text-muted"><Icon name="file" /></span><span>{target.label}</span>
      </div>}
      {staleRevision && <p className="my-1 text-xs text-muted">Started on an earlier artifact revision.</p>}
      {!!thread?.messages?.length && <article aria-label="Conversation" className="mb-2 grid gap-3">
        {thread.messages.map((message, index) => <ConversationMessage key={message.id ?? index}
          body={message.text} deleted={message.deleted} reply={index > 0} hideReviewerRole
          actor={{ role: message.agent ? 'agent' : 'reviewer', name: message.agent && message.name === 'Agent' ? undefined : message.name }}
          actions={canComment && !message.deleted && rights?.messages.includes(index) &&
            <CanvasActions label={index > 0 ? 'Reply actions' : 'Comment actions'}
              onDelete={opener => setConfirm({ index, snapshot, opener })} />} />)}
      </article>}
      {requestStatus}
    </div>}
    {deleting ? <>
      <header className="flex min-h-11 items-center px-[var(--drawer-gutter)]">
        <h2 ref={confirmationHeading} tabIndex={-1} className="inbox-heading m-0">{deleteLabel}?</h2>
      </header>
      <div className={drawerScroll}>
        <p className="my-1 text-[.9375rem]">{deleting.index === null ? `This permanently deletes ${thread?.messages?.length ?? 0} ${thread?.messages?.length === 1 ? 'message' : 'messages'}. Sent requests stay in the history.` :
          'Only this message will be removed. Replies and sent requests stay.'}</p>
      </div>
      <div className="flex shrink-0 flex-wrap justify-end gap-1 px-2.5 py-1.5">
        <ReviewButton onClick={cancel}>Cancel</ReviewButton>
        <ReviewButton primary onClick={() => { cancel(); onDelete(deleting.index) }}>{deleteLabel}</ReviewButton>
      </div>
    </> : agentRequest ?? composer}
  </dialog>
}

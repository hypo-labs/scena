import { Menu } from '@base-ui/react/menu'
import { useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, Ref, RefObject } from 'react'
import { targetStates } from '../preview/use-preview-bridge'
import type { Target, TargetGeometry } from '../preview/preview-protocol'
import { guest } from '../review/guest-access'
import { actorRoles } from '../review/use-review'
import type { Actor, Snapshot, Thread } from '../review/use-review'
import { menuItem, menuPopup } from '../ui/menu'
import { buttonClass, Icon, IconButton, PanelFilters, PanelSearch, ReviewButton } from '../ui/review-controls'
import { CommentComposer, pickPrompt, targetName, threadTitle } from './comment-composer'
import type { Pick, useCommentComposer } from './comment-composer'
import { ReplyComposer } from './reply-composer'
import { MessageMarkdown, messageMarkdownText } from './message-markdown'
import type { useReplyComposer } from './reply-composer'

export type NumberedThread = { thread: Thread, number: number }
export type Filter = Thread['lifecycle']
export type DrawerSize = 'medium' | 'expanded'

export const drawerScroll = 'inbox-content min-h-[var(--inbox-content-min,0px)] flex-1 overflow-auto overscroll-x-contain ' +
  'overscroll-y-[var(--inbox-scroll-chain,contain)] px-[var(--drawer-gutter)] pt-2 pb-3 [scrollbar-width:thin] phone:pt-3'
export const drawerClass = 'inbox-drawer pointer-events-auto flex min-h-0 flex-col rounded-surface ' +
  'border border-solid border-border bg-panel text-[.8125rem] leading-[1.42] [overflow-wrap:anywhere]'

type Pane =
  | {
      page: 'list', filter: Filter, query: string, threads: NumberedThread[], scrollRef: Ref<HTMLDivElement>,
      onFilter: (filter: Filter) => void, onQuery: (query: string) => void,
      onOpen: (thread: Thread, opener: HTMLButtonElement) => void,
    }
  | {
      page: 'conversation', thread: Thread, review: Snapshot, replies: ReturnType<typeof useReplyComposer>,
      pending: boolean, canReplace: boolean, manualReference: boolean,
      onCopy: (reference: string) => void, onReveal: () => void, onReplace: () => void, onLifecycle: () => void,
      onDeleteThread?: () => void, onDeleteMessage?: (id?: string) => void,
    }
  | { page: 'delete', count: number, pending: boolean, onCancel: () => void, onConfirm: () => void }
  | { page: 'compose', composer: ReturnType<typeof useCommentComposer>, onPick: () => void }
  | {
      page: 'replace', thread: Thread, pick: Pick | null, pending: boolean, canPick: boolean, onPick: () => void,
      onConfirm: () => void,
    }

type ThreadPanelProps = {
  id?: string
  pane: Pane
  size: DrawerSize
  modal: boolean
  style?: CSSProperties
  number?: number
  feedback: ReactNode
  drawerRef: RefObject<HTMLDialogElement | null>
  headingRef: Ref<HTMLHeadingElement>
  geometry: ReadonlyMap<string, TargetGeometry>
  canWrite: boolean
  canManageThreads: boolean
  reviewNotifications?: ReactNode
  reviewMute?: ReactNode
  agentRequest?: ReactNode
  requestStatus?: ReactNode
  onSend?: (thread: string, opener: HTMLButtonElement) => void
  onBack: () => void
  onClose: () => void
  onSize: (size: DrawerSize) => void
}

export function ThreadPanel({ id = 'inbox-drawer', pane, size, modal, style, number, feedback, drawerRef, headingRef, geometry, canWrite, canManageThreads, reviewNotifications, reviewMute, agentRequest, requestStatus, onSend, onBack, onClose, onSize }: ThreadPanelProps) {
  const drag = useRef<{ id: number, y: number } | null>(null)
  const titleText = useRef<HTMLSpanElement>(null)
  const [titleClipped, setTitleClipped] = useState(false)
  const targetTitle = pane.page === 'list' ? 'Inbox' :
    pane.page === 'compose' ? 'Comment' : pane.page === 'replace' ? 'Replace attachment' :
    pane.page === 'delete' ? 'Delete thread?' :
    threadTitle(pane.thread.original_target)
  const conversation = pane.page === 'conversation'
  const attachment = conversation ? geometry.get(pane.thread.thread) : undefined
  const titleLabel = conversation && number ? `Thread #${number}: ${targetTitle}` : undefined
  const titleId = id === 'inbox-drawer' ? 'inbox-title' : id + '-title'
  useLayoutEffect(() => {
    const heading = titleText.current?.parentElement
    if (!heading) return
    const measure = () => setTitleClipped(heading.scrollWidth > heading.clientWidth)
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(heading)
    document.fonts.addEventListener('loadingdone', measure)
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', measure)
    }
  }, [conversation, targetTitle])
  const title = <h1 ref={headingRef} id={titleId} tabIndex={-1} title={targetTitle} aria-label={titleLabel}
    className={'inbox-heading m-0 min-w-0 outline-none ' + (conversation
      ? 'truncate px-[var(--drawer-gutter)] pb-2 phone:px-2'
      : 'flex-1 line-clamp-2')}>
    {conversation ? <span ref={titleText}>{targetTitle}</span> : targetTitle}
  </h1>
  return <dialog ref={drawerRef} id={id} role={modal ? undefined : 'complementary'}
    aria-labelledby={titleId} data-ui data-review-occluder data-size={size} data-page={pane.page}
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => {
      if (modal && event.target === event.currentTarget && event.clientY < event.currentTarget.getBoundingClientRect().top) onClose()
    }}
    className={drawerClass} style={style}>
    {pane.page !== 'delete' && <div aria-hidden="true" className="hidden h-5 shrink-0 touch-none cursor-ns-resize place-items-center phone:grid"
      onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { id: event.pointerId, y: event.clientY }
      }}
      onPointerUp={event => {
        if (drag.current?.id !== event.pointerId) return
        const delta = event.clientY - drag.current.y
        drag.current = null
        if (Math.abs(delta) >= 28) onSize(delta < 0 ? 'expanded' : 'medium')
      }}
      onPointerCancel={() => { drag.current = null }}>
      <span className="h-1 w-[34px] rounded-control bg-border" />
    </div>}
    <header className="shrink-0 phone:border-0 phone:border-b phone:border-solid phone:border-border">
      <div className="flex min-h-10 touch:min-h-12 items-center gap-0.5 ps-[var(--drawer-gutter)] pe-1 phone:gap-0 phone:ps-2 phone:pe-1">
        {pane.page !== 'list' && <IconButton icon="left"
          label={pane.page === 'replace' || pane.page === 'delete' ? 'Back to conversation' : 'Back to inbox'}
          className="-ms-2 me-0.5" onClick={onBack} />}
        {conversation ? <>
          <div className="flex-1" />
          <IconButton icon="locate" label="Show on artifact" title="Show on artifact" onClick={pane.onReveal} />
          {onSend && <IconButton data-agent-opener icon="send" label="Send to agent" title="Send to agent" aria-expanded={!!agentRequest}
            onClick={event => onSend(pane.thread.thread, event.currentTarget)} />}
          {canManageThreads && <ResolveButton thread={pane.thread} pending={pane.pending} onClick={pane.onLifecycle} />}
          <ThreadActions {...pane} showReplace={canWrite && canManageThreads} container={modal ? drawerRef : undefined} />
        </> : <>{title}{reviewNotifications}</>}
        {modal && pane.page !== 'delete' && <IconButton icon={size === 'expanded' ? 'minimize' : 'maximize'}
          label={size === 'expanded' ? 'Show less of the inbox' : 'Expand inbox'}
          onClick={() => onSize(size === 'expanded' ? 'medium' : 'expanded')} />}
        <IconButton icon="close" label={pane.page === 'compose' ? 'Close comment draft' : 'Close inbox'} onClick={onClose} />
      </div>
      {conversation && <div className="flex min-w-0 items-center gap-0.5 pr-1">
        <div className="min-w-0 flex-1">{title}</div>{reviewMute}{reviewNotifications}
      </div>}
    </header>
    {!conversation && feedback}
    {pane.page === 'list' && <InboxList {...pane} />}
    {pane.page === 'conversation' && <Conversation key={pane.thread.thread} {...pane} canWrite={canWrite}
      attachment={attachment} agentRequest={agentRequest} requestStatus={requestStatus} feedback={feedback}
      originalTitle={targetTitle} titleClipped={titleClipped}
      container={modal ? drawerRef : undefined} />}
    {pane.page === 'compose' && <CommentComposer composer={pane.composer} scrollClass={drawerScroll}
      onPick={pane.onPick} />}
    {pane.page === 'replace' && <ReplacementDraft {...pane} />}
    {pane.page === 'delete' && <DeleteConfirmation {...pane} />}
  </dialog>
}

function InboxList({ filter, query, threads, scrollRef, onFilter, onQuery, onOpen }:
  Extract<Pane, { page: 'list' }>) {
  return <InboxItems filter={filter} query={query} scrollRef={scrollRef} onFilter={onFilter} onQuery={onQuery}
    onOpen={onOpen} rows={threads.map(({ thread }) => ({ item: thread, id: thread.thread, filter: thread.lifecycle,
      body: thread.deleted ? deletedMessage : thread.body, context: [targetName(thread.original_target), thread.original_target.quote,
        targetName(thread.current_target), thread.current_target.quote], replies: thread.replies.map(reply => reply.body) }))} />
}

type InboxRow<T> = { item: T, id: string, filter: Filter, body: string, context: string[], replies: string[], source?: string, detail?: ReactNode }

export function InboxItems<T>({ filter, query, rows, scrollRef, onFilter, onQuery, onOpen, children }: {
  filter: Filter
  query: string
  rows: InboxRow<T>[]
  scrollRef?: Ref<HTMLDivElement>
  onFilter: (filter: Filter) => void
  onQuery: (query: string) => void
  onOpen: (item: T, opener: HTMLButtonElement) => void
  children?: ReactNode
}) {
  const search = query.trim().toLocaleLowerCase()
  const matches = rows.filter(row => {
    if (row.filter !== filter) return false
    if (!search) return true
    const messages = [row.body, ...row.replies]
    return [...messages, ...row.context].some(text => text.toLocaleLowerCase().includes(search)) ||
      messages.some(body => messageMarkdownText(body).toLocaleLowerCase().includes(search))
  })
  const openCount = rows.filter(row => row.filter === 'open').length
  return <div ref={scrollRef} className={drawerScroll}>
    <PanelSearch label="Search threads" value={query} onChange={onQuery} />
    <PanelFilters<Filter> label="Thread status" current={filter} onChange={onFilter} className="mb-1"
      options={[
        { value: 'open', label: 'Open', count: openCount },
        { value: 'resolved', label: 'Resolved', count: rows.length - openCount },
      ]} />
    {matches.length ? <ul className="m-0 list-none p-0">
      {matches.map(row =>
        <li key={row.id} className="border-0 border-solid border-border [&+li]:border-t">
          <ReviewButton data-thread-row={row.id} onClick={event => onOpen(row.item, event.currentTarget)}
            className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-2 px-1 py-3 text-left text-ink">
            <span className="min-w-0">
              {row.source && <span className="block truncate text-xs text-muted">{row.source}</span>}
              <span className="line-clamp-2 whitespace-pre-wrap text-[.9375rem] leading-[1.35]"><MessageMarkdown body={row.body} summary /></span>
              {row.detail}
            </span>
            <span className="text-muted"><Icon name="right" /></span>
          </ReviewButton>
        </li>)}
    </ul> : <p className="my-2 text-muted">{search ? 'No matching conversations.' : `No ${filter} threads.`}</p>}
    {children}
  </div>
}

function ResolveButton({ thread, pending, onClick }: { thread: Thread, pending: boolean, onClick: () => void }) {
  const resolved = thread.lifecycle === 'resolved'
  const label = resolved ? 'Reopen' : 'Resolve'
  return <IconButton icon={resolved ? 'reopen' : 'check'} label={label} title={label}
    disabled={pending} onClick={onClick} />
}

const deletedMessage = 'Message deleted'
const deleteItem = menuItem + ' text-[var(--margin-rust)]'

function ThreadActions({ thread, review, showReplace, canReplace, container, onCopy, onReplace, pending, onDeleteThread }:
  Extract<Pane, { page: 'conversation' }> & { showReplace: boolean, container?: RefObject<HTMLDialogElement | null> }) {
  return <Menu.Root>
    <Menu.Trigger className={buttonClass + ' inline-flex items-center justify-center px-0'} aria-label="Thread actions">
      <Icon name="more" />
    </Menu.Trigger>
    <Menu.Portal container={container}>
      <Menu.Positioner data-ui side="bottom" sideOffset={3} align="end" className="z-20">
        <Menu.Popup className={menuPopup}>
          <Menu.Item className={menuItem} onClick={() => onCopy(review.review + '/' + thread.thread)}>Copy reference</Menu.Item>
          {!guest && showReplace &&
            <Menu.Item className={menuItem} disabled={!canReplace} onClick={onReplace}>Replace attachment</Menu.Item>
          }
          {onDeleteThread && <Menu.Item className={deleteItem} disabled={pending} onClick={onDeleteThread}>
            Delete thread
          </Menu.Item>}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

export function MessageActions({ onDelete, pending, reply, container, wholeThread }: {
  wholeThread?: boolean
  onDelete: () => void, pending: boolean, reply?: boolean, container?: RefObject<HTMLDialogElement | null>,
}) {
  return <Menu.Root>
    <Menu.Trigger className={buttonClass + ' inline-flex items-center justify-center px-0'}
      aria-label={wholeThread ? 'Thread actions' : reply ? 'Reply actions' : 'Comment actions'}>
      <Icon name="more" />
    </Menu.Trigger>
    <Menu.Portal container={container}>
      <Menu.Positioner data-ui side="bottom" sideOffset={3} align="end" className="z-20">
        <Menu.Popup className={menuPopup}>
          <Menu.Item className={deleteItem} disabled={pending} onClick={onDelete}>
            {wholeThread ? 'Delete thread' : 'Delete message'}
          </Menu.Item>
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

export function DeleteConfirmation({ count, pending, onCancel, onConfirm }: Extract<Pane, { page: 'delete' }>) {
  return <>
    <div className={drawerScroll}>
      <p className="my-1 text-[.9375rem]">This permanently deletes {count} {count === 1 ? 'message' : 'messages'}.</p>
    </div>
    <div className="flex shrink-0 flex-wrap justify-end gap-1 px-2.5 py-1.5">
      <ReviewButton onClick={onCancel} disabled={pending}>Cancel</ReviewButton>
      <ReviewButton primary onClick={onConfirm} disabled={pending}>{pending ? 'Deleting thread…' : 'Delete thread'}</ReviewButton>
    </div>
  </>
}

function Conversation({ thread, review, replies, canWrite, canReplace, attachment, manualReference, agentRequest, requestStatus, feedback, onDeleteMessage, pending, container,
  originalTitle, titleClipped }:
  Extract<Pane, { page: 'conversation' }> & {
    canWrite: boolean, attachment?: TargetGeometry, agentRequest?: ReactNode, requestStatus?: ReactNode, feedback: ReactNode,
    container?: RefObject<HTMLDialogElement | null>, originalTitle: string, titleClipped: boolean,
  }) {
  const resolution = <ResolutionStatus resolved={thread.lifecycle === 'resolved'} actor={thread.status_actor} />
  return <>
    <div className={drawerScroll}>
      <ThreadAttachment thread={thread} originalTitle={originalTitle} titleClipped={titleClipped} />
      {attachment && !attachment.box && (attachment.status === 'hidden' || attachment.status === 'removed') &&
        <p className="my-1 text-xs text-muted">{targetStates[attachment.status]}</p>}
      <div role="status">
        {attachment?.status === 'ambiguous' && <div className="mb-2 rounded-control border border-solid border-border bg-field px-2.5 py-2">
          <UnconfirmedLocation approximate={!!attachment.box} canReplace={!guest && canWrite && canReplace} />
        </div>}
      </div>
      {resolution}
      {manualReference && <label className="mb-2 grid gap-1 text-xs">Thread reference
        <input className="review-field min-h-11 w-full rounded-control p-2 text-sm phone:text-base touch:text-base"
          readOnly value={review.review + '/' + thread.thread} onFocus={event => event.currentTarget.select()} />
      </label>}
      <article aria-label="Conversation" className="mt-0 mb-2 grid gap-3 phone:gap-5">
        <ConversationMessage body={thread.body} date={thread.created_at} actor={thread.actor} deleted={thread.deleted}
          actions={thread.can_delete && onDeleteMessage && <MessageActions pending={pending} container={container}
            onDelete={() => onDeleteMessage()} />} />
        {thread.replies.map(reply => <ConversationMessage key={reply.id} body={reply.body} date={reply.created_at} actor={reply.actor}
          reply deleted={reply.deleted} actions={reply.can_delete && onDeleteMessage && <MessageActions pending={pending}
            reply container={container} onDelete={() => onDeleteMessage(reply.id)} />} />)}
      </article>
      {requestStatus}
    </div>
    {feedback}
    {agentRequest ?? (canWrite && <ReplyComposer thread={thread.thread} composer={replies} />)}
  </>
}

function ThreadAttachment({ thread, originalTitle, titleClipped }: { thread: Thread, originalTitle: string, titleClipped: boolean }) {
  const { original_target: original, current_target: current } = thread
  const originalCapture = original.quote.trim() || original.label.trim()
  const originalText = original.quote || targetName(original)
  const currentText = current.quote || targetName(current)
  const changed = thread.current_revision !== thread.original_revision || JSON.stringify(current) !== JSON.stringify(original)
  const titleShortened = !!originalCapture && originalCapture.replace(/\s+/g, ' ') !== originalTitle
  if (!changed && !titleClipped && !titleShortened) return null

  const currentTitle = current.quote.trim() || current.label.trim() ? threadTitle(current) : currentText
  return <details className="review-attachment group mb-3 rounded-control">
    <summary className="flex min-h-8 touch:min-h-11 cursor-pointer list-none items-center gap-2 rounded-control px-2.5 py-1.5 hover:bg-[var(--margin-hover)] [&::-webkit-details-marker]:hidden">
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-semibold text-muted">{changed ? 'Current attachment' : 'Original attachment'}</span>
        {changed && <span className="block truncate text-sm group-open:hidden">{currentTitle}</span>}
      </span>
      <span className="text-muted group-open:rotate-180"><Icon name="down" /></span>
    </summary>
    <div className="grid gap-2 px-2.5 pb-2">
      {changed && <AttachmentText target={current} text={currentText} />}
      {(!changed || originalText !== currentText) && <div>
        {changed && <div className="text-xs font-semibold text-muted">Original attachment</div>}
        <AttachmentText target={original} text={originalText} />
      </div>}
    </div>
  </details>
}

function AttachmentText({ target, text }: { target: Target, text: string }) {
  const Text = 'kind' in target && target.kind === 'range' ? 'blockquote' : 'p'
  return <Text className="m-0 text-sm whitespace-pre-wrap">{text}</Text>
}

export function UnconfirmedLocation({ approximate = false, canReplace = false }: { approximate?: boolean, canReplace?: boolean }) {
  return <span className="flex items-start gap-2 text-xs">
    <span className="text-[var(--margin-rust)]"><Icon name="locationUnconfirmed" /></span>
    <span>
      <strong className="block font-semibold text-ink">{approximate ? 'Approximate location' : targetStates.ambiguous}</strong>
      <span className="text-muted">{approximate ? 'The pin shows an estimated location. Your comment is saved.' :
        "Your comment is saved. Scena couldn't match the attachment to one location in the preview."}
        {canReplace && ' Choose Replace attachment in Thread actions to select the location again.'}</span>
    </span>
  </span>
}

export function ResolutionStatus({ resolved, actor }: { resolved: boolean, actor?: Actor }) {
  const resolvedLabel = actor ? `Resolved by ${actorName(actor)}` : 'Resolved'
  const label = resolved ? resolvedLabel : 'Open'
  return <p role="status" title={label} className="m-0 mb-1 h-4 truncate text-xs leading-4 text-muted">{label}</p>
}

const displayDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

function actorName(actor?: Actor) {
  if (actor?.role === 'agent' && actor.name) return `${actor.name}’s agent`
  return actor?.name || (actor?.invite_id ? 'Guest' : actorRoles[actor?.role ?? 'reviewer'])
}

export function ConversationMessage({ body, date, actor, reply = false, deleted = false, actions, hideReviewerRole = false }: {
  body: string, date?: string, actor?: Actor, reply?: boolean, deleted?: boolean, actions?: ReactNode, hideReviewerRole?: boolean,
}) {
  const timestamp = date ? new Date(date) : undefined
  const role = actor?.invite_id ? 'Guest' : actorRoles[actor?.role ?? 'reviewer']
  const name = actorName(actor)
  const agent = actor?.role === 'agent'
  return <div className={'grid items-start gap-2.5 ' +
    (actions ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[auto_minmax(0,1fr)]')}>
    <span aria-hidden="true" className={'grid size-[26px] place-items-center phone:size-8 rounded-full text-[.6875rem] font-bold text-action ' +
      (reply ? 'bg-avatar-alt' : 'bg-avatar')}>
      {agent ? <Icon name="agent" /> : name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase()}
    </span>
    <div className="min-w-0">
      <header className="flex flex-wrap items-baseline justify-between gap-x-2 py-0.5">
        <div className="flex flex-wrap items-baseline gap-x-1.5">
          <strong className="text-[.875rem]">{name}</strong>
          {actor?.name && !agent && !(hideReviewerRole && role === 'Reviewer') && <span className="text-xs text-muted">{role}</span>}
        </div>
        {timestamp && Number.isFinite(timestamp.valueOf()) && <time dateTime={date} className="text-xs whitespace-nowrap text-muted">
          {displayDate.format(timestamp)}
        </time>}
      </header>
      <div className={'mt-0.5 mb-0 text-[.9375rem] leading-[1.44] whitespace-pre-wrap' + (deleted ? ' text-muted italic' : '')}>
        {deleted ? deletedMessage : <MessageMarkdown body={body} />}
      </div>
    </div>
    {actions}
  </div>
}

function ReplacementDraft({ thread, pick, pending, canPick, onPick, onConfirm }: Extract<Pane, { page: 'replace' }>) {
  return <>
    <div className={drawerScroll}>
      <blockquote className="m-0 whitespace-pre-wrap">{thread.deleted ? deletedMessage : <MessageMarkdown body={thread.body} />}</blockquote>
      <p className="my-2 rounded-control bg-field px-2.5 py-2 text-[.8rem]">
        {pick ? pick.target.quote || targetName(pick.target) : pickPrompt}
      </p>
      {pick?.target.incomplete && <p className="my-1 text-xs">Target evidence incomplete</p>}
      {pick?.target.truncated && <p className="my-1 text-xs">Target evidence truncated</p>}
    </div>
    <div className="flex shrink-0 flex-wrap justify-end gap-1 px-2.5 py-1.5">
      <ReviewButton disabled={!canPick} onClick={onPick}>{pick ? 'Pick another target' : 'Pick a target'}</ReviewButton>
      <ReviewButton primary disabled={!pick || pending} onClick={onConfirm}>Confirm replacement</ReviewButton>
    </div>
  </>
}

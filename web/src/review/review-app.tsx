import { useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { HostedAccount, ReviewAccessProps } from '../access/hosted-app'
import { ManageAccess } from '../access/manage-access'
import { useHostedPreview } from '../access/use-hosted-preview'
import { authenticated } from '../access/hosted-api'
import type { Session } from '../access/hosted-api'
import { ArtifactPreview, placeSelection } from '../preview/artifact-preview'
import type { PreviewSpace } from '../preview/artifact-preview'
import { usePreviewBridge } from '../preview/use-preview-bridge'
import { isRecord } from '../preview/preview-protocol'
import type { Box, DraftCapture, RevealBoundary, Target } from '../preview/preview-protocol'
import { pickPrompt, useCommentComposer } from '../threads/comment-composer'
import type { Pick } from '../threads/comment-composer'
import { useReplyComposer } from '../threads/reply-composer'
import { ThreadPanel } from '../threads/thread-panel'
import type { DrawerSize, Filter } from '../threads/thread-panel'
import { Icon, Button, Select } from '../ui/controls'
import { usePageTitle } from '../use-page-title'
import { ReviewTour, useReviewTour } from './review-tour'
import { useMobileControls } from './mobile-controls'
import { ReviewToolbar, statusText } from './review-toolbar'
import { TransferPanel } from './transfer-panel'
import { FormSubmissionDialog, useFormSubmission } from './form-submission'
import { ConnectionsDialog, useConnections } from './connections'
import { DisplayNameDialog, useReviewIdentity } from './review-identity'
import { canWrite as localCanWrite, hosted, legacyLocalRetry, localReview, readOnly, useReview } from './use-review'
import { NotificationCenter, ReviewMuteButton } from '../notifications/notification-center'
import { useNotifications } from '../notifications/use-notifications'
import { guest, GuestGate, useGuestPreview } from './guest-access'
import type { ReviewDeletion, Thread, WriteProgress } from './use-review'

type View = { page: 'closed' | 'list' | 'compose' | 'pick-draft' } |
  { page: 'conversation' | 'reveal' | 'replace' | 'pick-replacement', thread: string } |
  { page: 'delete', thread: string, input: ReviewDeletion, scrollTop: number }
type Undo = { thread: string, previous: Filter, current: Filter, version: number }
type DraftPick = Pick & { capture?: DraftCapture }
const emptySpace: PreviewSpace = { width: 0, height: 0, covers: [] }
export const phoneReviewLayout = '(max-width: 850px), (pointer: coarse) and (max-height: 500px)'

type ReviewProps = {
  account?: HostedAccount
  renderStatus?: (props: ReviewAccessProps) => ReactNode
}

type EmbeddedReview = {
  boardId: string
  onWrite: WriteProgress
  id: string
  active: boolean
  showPins: boolean
  panelOpen: boolean
  threadRequest?: { thread: string, nonce: string }
  overlay: HTMLDivElement | null
  panelRight: number
  onTourPost?: () => void
  onTourInspect?: (inspecting: boolean) => void
  onOpenPanel: () => void
  onClosePanel: () => void
  onReveal: (peekUnderDrawer: boolean) => void
  onReturn: () => boolean
  onExitFocus?: () => void
  fallbackFocus: () => void
  canWrite: boolean
  canManageThreads: boolean
  shared: boolean
  session?: Session
  commentRequest?: string
  scale: number
  title: string
  onPhase: (phase: 'loading' | 'ready' | 'unavailable') => void
  onHandoffPosted?: (thread: string) => void
  onSendReview?: (thread: string, opener?: HTMLButtonElement, automatic?: boolean) => void
  agentRequest?: { thread: string, editor: ReactNode }
  reviewRequestStatus?: (thread: string) => ReactNode
}

function canDelete(thread: Thread, input: ReviewDeletion, canWrite: boolean, canDeleteThread: boolean) {
  if (input.kind === 'thread') return canDeleteThread && thread.replies.length + 1 === input.message_count
  const message = input.kind === 'comment' ? thread : thread.replies.find(reply => reply.id === input.id)
  return canWrite && message?.can_delete && !message.deleted
}

export function ReviewApp({ account, renderStatus }: ReviewProps) {
  const onObserve = useRef<((data: unknown) => void) | null>(null)
  const state = useReview(data => onObserve.current?.(data), account?.session)
  const { access, review, connection, refresh, unlocked } = state
  const onSessionEnded = useEffectEvent(() => account?.onSessionEnded())
  useEffect(() => {
    if (access === 'signed-out') onSessionEnded()
  }, [access])
  usePageTitle(review ? review.title?.trim() || 'Untitled artifact' : undefined)

  if (guest && (access === 'pin' || access === 'denied')) return <GuestGate access={access} onUnlock={unlocked} />
  if (account && !review && renderStatus) return renderStatus({
    denied: access === 'denied' || access === 'revoked',
    revoked: access === 'revoked',
    unavailable: !!connection, onRetry: refresh,
  })
  return <ReviewSurface state={state} account={account} onObserve={onObserve} />
}

export function ReviewSurface({ state, account, onObserve, embedded }: {
  state: ReturnType<typeof useReview>, account?: HostedAccount, onObserve: RefObject<((data: unknown) => void) | null>,
  embedded?: EmbeddedReview,
}) {
  const { review: currentReview, connection, refresh, reportUnavailable, write, writeSubmission } = state
  const [historyRevision, setHistoryRevision] = useState<string>()
  const [transferOpen, setTransferOpen] = useState(false)
  const defaultRevision = currentReview?.latest_published_revision ?? currentReview?.revision
  const selectedRevision = historyRevision ?? defaultRevision
  const historical = !embedded && selectedRevision !== currentReview?.revision
    ? currentReview?.history?.find(entry => entry.revision === selectedRevision)
    : undefined
  const review = useMemo(() => historical && currentReview ? {
    ...currentReview, revision: historical.revision, preview: historical.preview, connect: undefined,
    threads: currentReview.threads.filter(thread => thread.original_revision === historical.revision || thread.current_revision === historical.revision)
      .map(thread => ({
        ...thread, can_delete: false, can_delete_thread: false,
        ...(thread.original_revision === historical.revision ? {
          current_revision: thread.original_revision, current_target: thread.original_target,
        } : {}),
      })),
  } : currentReview, [currentReview, historical])
  const reviewReadOnly = Boolean(historical || review?.transfer_read_only)
  const session = account?.session ?? embedded?.session
  const enabled = !embedded || embedded.active || embedded.panelOpen
  const canWrite = !reviewReadOnly && (embedded ? enabled && embedded.canWrite : account ? review?.capabilities?.comment === true : localCanWrite && review?.local_write !== false)
  const canEditIdentity = !session && !guest && (localReview || hosted || canWrite || !!embedded && !readOnly) && !embedded?.shared
  const identity = useReviewIdentity(!embedded, canEditIdentity)
  const tour = useReviewTour(session?.user.id)
  const name = canEditIdentity ? identity.name : undefined
  const canManageThreads = !reviewReadOnly && (embedded ? enabled && embedded.canManageThreads : account ? review?.capabilities?.edit === true : !guest && (localReview || hosted || canWrite))
  const canManageAccess = !embedded && review?.capabilities?.manage_access === true
  // Browser Back may already have changed the URL while this canvas is saving.
  const scope = embedded ? '/boards/' + embedded.boardId + '/' + embedded.id : location.pathname
  const embeddedId = useId()
  const inboxId = embedded ? embeddedId + '-inbox' : undefined
  const persist = !account && !embedded?.session && !embedded?.shared
  const scale = embedded?.scale ?? 1
  const [managingAccess, setManagingAccess] = useState(false)
  const [linkedFilter] = useState<Filter | null>(() => {
    const value = !embedded && new URLSearchParams(location.search).get('threads')
    return value === 'open' || value === 'resolved' ? value : null
  })
  const [linkedThread] = useState(() => !embedded && new URLSearchParams(location.search).get('thread'))
  const [locate, setLocate] = useState(0)
  const [view, setView] = useState<View>({ page: linkedFilter || linkedThread ? 'list' : 'closed' })
  const [expanded, setExpanded] = useState(!!embedded || Boolean(linkedFilter || linkedThread))
  const [phone, setPhone] = useState(() => window.matchMedia(phoneReviewLayout).matches)
  const [size, setSize] = useState<DrawerSize>('medium')
  const [filter, setFilter] = useState<Filter>(linkedFilter ?? 'open')
  const [query, setQuery] = useState('')
  const [pick, setPick] = useState<DraftPick | null>(null)
  const [replacement, setReplacement] = useState<Pick | null>(null)
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [undo, setUndo] = useState<Undo>()
  const [space, setSpace] = useState<PreviewSpace>(emptySpace)
  const [focusedSelection, setFocusedSelection] = useState<{ id: number, session: string | undefined, box: Box | undefined }>()
  const mutation = useRef(false)
  const shell = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLElement>(null)
  const previewRegion = useRef<HTMLDivElement>(null)
  const drawerElement = useRef<HTMLDialogElement>(null)
  const focusComment = useRef(false)
  const inspectButton = useRef<HTMLButtonElement>(null)
  const nameOpener = useRef<HTMLButtonElement | null>(null)
  const expandButton = useRef<HTMLButtonElement>(null)
  const connectionsButton = useRef<HTMLButtonElement>(null)
  const focusExpanded = useRef(false)
  const threadsButton = useRef<HTMLButtonElement>(null)
  const shareButton = useRef<HTMLButtonElement>(null)
  const optionsButton = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const returnButton = useRef<HTMLButtonElement>(null)
  const returnPanel = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const listScroll = useRef(0)
  const opener = useRef<HTMLButtonElement | null>(null)
  const focusRow = useRef('')
  const priorView = useRef(view)
  const handledComment = useRef<string>(undefined)
  const handledThread = useRef<string>(undefined)
  const revision = review?.revision
  const notifications = useNotifications({
    enabled: !embedded && !guest && !!review && !state.access && (!!account || localReview && canWrite),
    session: account?.session, review: review?.review,
  })
  const selected = 'thread' in view ? view.thread : undefined
  const thread = review?.threads.find(thread => thread.thread === selected)
  const canDeleteThread = !!thread?.can_delete_thread && (!embedded || canWrite)
  const activeAttachment = (!embedded || embedded.panelOpen) && view.page === 'conversation' ? view.thread : undefined
  const trackPins = !embedded || embedded.showPins
  const numbered = useMemo(() => trackPins ? review?.threads.map((thread, index) => ({ thread, number: index + 1 })) ?? [] : [],
    [trackPins, review?.threads])
  const geometryTargets = useMemo(() => numbered
    .filter(({ thread }) => thread.lifecycle === 'open' || thread.thread === selected)
    .map(({ thread }) => ({ thread: thread.thread, target: thread.current_target,
      sameRevision: thread.current_revision === revision,
      outline: thread.thread === activeAttachment })), [numbered, selected, revision, activeAttachment])
  const validPick = pick?.revision === revision ? pick : null
  const validReplacement = replacement?.revision === revision ? replacement : null
  const composer = useCommentComposer({
    name, write, onWrite: embedded?.onWrite, persist, scope,
    canSendToAgent: canWrite && (embedded ? !!embedded.onSendReview : !guest),
    onHandoffPosted: embedded?.onHandoffPosted,
    onHandoff: embedded?.onSendReview && (thread => {
      embedded.onOpenPanel()
      setExpanded(true)
      setView({ page: 'conversation', thread })
      embedded.onSendReview?.(thread, undefined, true)
    }),
    pick: validPick,
    clearPick: () => {
      setPick(null)
      if (priorView.current.page === 'compose') preview.changeMode('browse', false)
    },
    onPosted: sentToAgent => {
      tour.onPost(sentToAgent)
      embedded?.onTourPost?.()
      setNotice(sentToAgent ? 'Comment posted and queued for an agent.' : 'Comment posted.')
      if (priorView.current.page !== 'compose') return
      opener.current = null
      setSize('medium')
      if (phone) setExpanded(false)
      setView({ page: 'closed' })
      embedded?.onClosePanel()
    },
    refresh, reportUnavailable,
  })
  const replies = useReplyComposer({ refresh, reportUnavailable, name, write, onWrite: embedded?.onWrite, canWrite, persist, scope })
  let connectionReader: string | undefined
  if (account) connectionReader = 'account/' + account.session.user.id
  else if (!authenticated && !guest) {
    connectionReader = hosted ? 'trusted-network-browser' : legacyLocalRetry && review?.submissionScope ? 'local-owner' : readOnly ? 'tailnet-reader' : 'local-reader'
  }
  const connections = useConnections(embedded || reviewReadOnly ? undefined : review, connectionReader, setNotice)
  const { grant: connect, online } = connections
  const previousConnections = useRef({ scope: connections.scope, open: connections.open })
  useLayoutEffect(() => {
    if (previousConnections.current.open && previousConnections.current.scope !== connections.scope) {
      (connectionsButton.current ?? expandButton.current)?.focus({ preventScroll: true })
    }
    previousConnections.current = { scope: connections.scope, open: connections.open }
  }, [connections.scope, connections.open])
  const submissionScope = !reviewReadOnly && !embedded && review?.submissionSession === account?.session.csrf_token
    ? review?.submissionScope : undefined
  const submission = useFormSubmission(review, submissionScope, !connection && !state.access &&
    !connections.open && !(canEditIdentity && identity.editing && view.page === 'closed'), writeSubmission)
  const preview = usePreviewBridge(revision, geometryTargets, {
    onSubmit: submissionScope ? submission.propose : undefined,
    onReset: () => { setPick(null); setReplacement(null); submission.reset() },
    onBrowse: finishInspect,
    onRestoreControls: () => mobile.restore(),
    onEscape: () => {
      if (mobile.hidden) mobile.restore()
      else if (tour.phase === 'active') tour.exit()
      else if (view.page === 'pick-draft') finishInspect()
      else embedded?.onExitFocus?.()
    },
    onPick: openComment,
    onCapture: (target, capture) => {
      if (!canSelect) return
      if (target) openComment(target, capture)
      else setNotice('Select visible text and try again.')
    },
    onObservation: ({ request, revision, status }) => {
      if (!guest && !embedded?.shared && (canWrite || session)) {
        void write('/observations/' + request, { revision, status }).catch(() => {})
      }
    },
  }, online ? connect?.id : undefined)
  const previewPath = preview.closed ? undefined : online && connect?.preview ? connect.preview : review?.preview
  const guestPreviewSrc = useGuestPreview(previewPath, preview.generation)
  const hostedPreviewSrc = useHostedPreview(review?.review, session, revision, previewPath, preview.generation, refresh, online ? connect?.id : undefined)
  const previewSrc = session ? hostedPreviewSrc : guestPreviewSrc
  useLayoutEffect(() => {
    onObserve.current = data => preview.observe(data, review)
    return () => { onObserve.current = null }
  }, [onObserve, preview, review])
  const ready = !preview.closed && preview.phase.state === 'ready'
  const drawer = (!embedded || embedded.panelOpen) && ((view.page === 'list' && !!review) || view.page === 'compose' ||
    !!thread && (view.page === 'conversation' || (view.page === 'replace' || view.page === 'delete')))
  const inspecting = preview.mode !== 'browse'
  const onTourInspect = embedded?.onTourInspect
  useLayoutEffect(() => {
    if (!onTourInspect) return
    onTourInspect(inspecting)
    return () => onTourInspect(false)
  }, [onTourInspect, inspecting])
  const showIdentity = enabled && canEditIdentity &&
    !!review && identity.editing && view.page === 'closed' && !inspecting
  const mobile = useMobileControls(!embedded && phone && ready && !inspecting && view.page === 'closed' &&
    !showIdentity && !managingAccess && !connections.open && !submission.open && !transferOpen &&
    tour.phase !== 'active' && !state.access, () => setExpanded(false))
  const setHoldRecovery = useEffectEvent((active: boolean) => preview.setHoldRecovery(active))
  useLayoutEffect(() => {
    if (!mobile.hidden) return
    setHoldRecovery(true)
    return () => setHoldRecovery(false)
  }, [mobile.hidden, preview.sessionId])
  const canPick = canWrite && ready && review?.source_status === 'available' &&
    !pending && !composer.pending && !composer.attempt && !submission.open
  const isRangePick = !!validPick && 'kind' in validPick.target && validPick.target.kind === 'range'
  const canSelect = !mobile.hidden && canPick && !showIdentity && !managingAccess && (!embedded || embedded.active || inspecting) &&
    (view.page === 'closed' || view.page === 'pick-draft' || (view.page === 'pick-replacement' && canManageThreads))
  const selection = canSelect ? preview.selection : null
  const selectionFocused = selection && focusedSelection?.id === selection.id &&
    focusedSelection.session === preview.sessionId ? focusedSelection : undefined
  const selectionBox = selectionFocused ? selectionFocused.box : selection?.input === 'pointer'
    ? placeSelection(selection.boxes, space) : undefined
  const syncSelectionFocus = useEffectEvent((id: number, focused: boolean) => preview.setSelectionFocus(id, focused))
  useLayoutEffect(() => {
    if (!selectionFocused) return
    syncSelectionFocus(selectionFocused.id, true)
    return () => syncSelectionFocus(selectionFocused.id, false)
  }, [selectionFocused])
  const activateSelection = selection ? () => preview.captureSelection(selection.id) : undefined
  const replacingSelection = view.page === 'pick-replacement'
  const selectionButton = selection && <Button
    aria-label={replacingSelection ? 'Use selected text' : 'Comment on selected text'}
    aria-keyshortcuts="Control+Alt+M Meta+Alt+M" variant="primary"
    className={'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-2 ' + (selectionBox ? 'shadow-lift' : '')}
    onFocus={() => setFocusedSelection({ id: selection.id, session: preview.sessionId, box: selectionBox })}
    onBlur={() => setFocusedSelection(undefined)}
    onMouseDown={event => event.preventDefault()} onClick={activateSelection}>
    <Icon name="comment" />{replacingSelection ? 'Use selection' : 'Comment'}
  </Button>
  const draftAvailable = !!(composer.body || composer.attempt || composer.sendToAgent || validPick)
  const undoThread = review?.threads.find(thread => thread.thread === undo?.thread)
  const canUndo = canManageThreads && undo && undoThread?.lifecycle === undo.current && undoThread.status_version === undo.version
  const showToolbar = !mobile.hidden && (!embedded || embedded.active || inspecting)
  const controlsOpen = showToolbar && expanded && (view.page !== 'list' || !!review)
  const threadsOpen = drawer && (phone || view.page !== 'compose')
  const status = statusText(preview, connection, review?.source_status)
  const publishedCopy = historical && historical.revision === currentReview?.latest_published_revision
  const accessNotice = reviewReadOnly ? (publishedCopy ? 'Published local copy · Read-only' : historical ? 'Original snapshot · Read-only' : 'Review transfer · Read-only') : !embedded && !account && !guest && review && !canWrite && !review.submissionScope
    ? localReview ? `Read-only comments. You can resolve existing threads. To post, run scena open --review ${review.review} --local and open the private launcher.`
      : 'Read-only access. Ask the owner for a private comment link.' : undefined
  const recoverPreview = !connection && review?.source_status === 'available' &&
    (preview.closed || preview.phase.state === 'timeout')
  const phase = connection || state.access || review?.source_status === 'unavailable' ||
    preview.phase.state === 'blocked' || preview.phase.state === 'timeout' ? 'unavailable' : ready ? 'ready' : 'loading'
  const reportPhase = useEffectEvent(() => embedded?.onPhase(phase))
  useLayoutEffect(() => { reportPhase() }, [phase, revision])

  const stopHiddenOutline = useEffectEvent(() => preview.clearDraftOutline())
  useLayoutEffect(() => {
    if (!drawer || (view.page !== 'compose' && view.page !== 'replace')) stopHiddenOutline()
  }, [drawer, view.page])

  const requestComment = useEffectEvent(() => {
    const request = embedded?.commentRequest
    if (!request || handledComment.current === request) return
    if (!enabled) {
      handledComment.current = request
      return
    }
    if (!canPick) return
    handledComment.current = request
    setExpanded(true)
    startInspect()
  })
  useLayoutEffect(() => { requestComment() }, [enabled, canPick, embedded?.commentRequest])

  const openLinkedThread = useEffectEvent(() => {
    if (!linkedThread || !review || handledThread.current === linkedThread) return
    handledThread.current = linkedThread
    const target = review.threads.find(item => item.thread === linkedThread)
    if (target) {
      setFilter(target.lifecycle)
      openThread(target)
    } else {
      openList()
      setNotice('This thread is no longer available.')
    }
  })
  useLayoutEffect(() => { openLinkedThread() }, [linkedThread, review?.threads])

  const requestThread = useEffectEvent(() => {
    const request = embedded?.threadRequest
    if (!embedded?.panelOpen || !request || handledThread.current === request.nonce) return
    const targetThread = review?.threads.find(item => item.thread === request.thread)
    if (!targetThread) return
    handledThread.current = request.nonce
    openThread(targetThread)
  })
  useLayoutEffect(() => { requestThread() }, [embedded?.panelOpen, embedded?.threadRequest, review?.threads])

  useLayoutEffect(() => {
    if (!controlsOpen || !focusExpanded.current) return
    focusExpanded.current = false
    const control = canPick ? inspectButton.current : threadsButton.current
    control?.focus({ preventScroll: true })
  }, [controlsOpen, canPick])

  useLayoutEffect(() => {
    const media = window.matchMedia(phoneReviewLayout)
    const update = () => setPhone(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])

  useLayoutEffect(() => {
    const panel = drawerElement.current
    if (!panel) return
    const active = document.activeElement
    const retainedFocus = active instanceof HTMLElement && panel.contains(active) ? active : null
    if (phone !== panel.matches(':modal')) {
      if (panel.open) panel.close()
      if (phone) panel.showModal()
    }
    if (!phone) panel.open = true
    ;(retainedFocus ?? heading.current)?.focus({ preventScroll: true })
  }, [drawer, phone])

  useLayoutEffect(() => {
    if (!enabled) return
    const viewport = window.visualViewport
    if (!viewport) return
    function fitViewport() {
      if (!viewport) return
      // Safari can pan and resize the visual viewport for its keyboard.
      // Keep pinch zoom under browser control.
      const keyboard = viewport.scale === 1 && viewport.height < window.innerHeight - 40
      for (const element of [shell.current, embedded ? drawerElement.current : null]) {
        if (!element) continue
        element.dataset.keyboard = String(keyboard)
        if (keyboard) {
          element.style.setProperty('--shell-height', viewport.height + 'px')
          element.style.setProperty('--shell-offset', viewport.offsetTop + 'px')
        } else {
          element.style.removeProperty('--shell-height')
          element.style.removeProperty('--shell-offset')
        }
      }
    }
    fitViewport()
    viewport.addEventListener('resize', fitViewport)
    viewport.addEventListener('scroll', fitViewport)
    window.addEventListener('resize', fitViewport)
    return () => {
      viewport.removeEventListener('resize', fitViewport)
      viewport.removeEventListener('scroll', fitViewport)
      window.removeEventListener('resize', fitViewport)
    }
  }, [enabled, drawer, !!embedded])

  useLayoutEffect(() => {
    // Inactive canvas previews without pins need no overlay geometry.
    if (!numbered.length && !enabled) return
    const surface = previewRegion.current
    if (!surface || !stage.current) return
    const occluders = Array.from(stage.current.querySelectorAll('[data-review-occluder]'))
    if (embedded && drawerElement.current) occluders.push(drawerElement.current)
    if (embedded && returnPanel.current) occluders.push(returnPanel.current)
    const measure = () => {
      const { left, top, width, height } = surface.getBoundingClientRect()
      const covers = occluders.map(element => element.getBoundingClientRect())
        .filter(box => box.width > 0 && box.height > 0)
        .map(({ x, y, width, height }): PreviewSpace['covers'][number] => [(x - left) / scale, (y - top) / scale, width / scale, height / scale])
      const next = { width: width / scale, height: height / scale, covers }
      setSpace(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(surface)
    for (const element of occluders) observer.observe(element)
    return () => observer.disconnect()
  }, [numbered.length, enabled, scale, drawer, phone, showToolbar, controlsOpen, size, view.page, inspecting, draftAvailable, notice, canUndo, preview.attachment, status, showIdentity, managingAccess, !!connect, !!notifications.feed, embedded?.panelRight])

  useLayoutEffect(() => {
    const previous = priorView.current
    priorView.current = view
    if (previous === view) return
    if (drawerElement.current) drawerElement.current.scrollTop = 0
    if (view.page === 'list') {
      if (list.current) list.current.scrollTop = listScroll.current
      const row = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button[data-thread-row]') ?? [])
        .find(button => button.dataset.threadRow === focusRow.current)
      focusRow.current = ''
      ;(row ?? heading.current)?.focus({ preventScroll: true })
    } else if (view.page === 'reveal' || view.page === 'pick-replacement' || view.page === 'pick-draft') {
      returnButton.current?.focus({ preventScroll: true })
    } else if (drawer) {
      if (drawerElement.current?.querySelector('[data-agent-panel]')) return
      if (view.page === 'conversation' && previous.page === 'delete' && previous.thread === view.thread && !pending) {
        const target = previous.input.kind === 'reply' ? previous.input.id : previous.input.kind
        const content = drawerElement.current?.querySelector<HTMLElement>('.inbox-content')
        const opener = Array.from(content?.querySelectorAll<HTMLButtonElement>('[data-delete-target]') ?? [])
          .find(button => button.dataset.deleteTarget === target)
        if (content && opener) {
          content.scrollTop = previous.scrollTop
          opener.focus({ preventScroll: true })
          return
        }
      }
      const field = !phone && view.page === 'compose' && focusComment.current
        ? drawerElement.current?.querySelector<HTMLTextAreaElement>('textarea') : null
      ;(field ?? heading.current)?.focus({ preventScroll: true })
      focusComment.current = false
    } else if (view.page === 'closed') {
      if (inspecting) return
      const bounds = opener.current?.getBoundingClientRect()
      if (opener.current?.isConnected && bounds?.width && bounds.top >= 0 && bounds.left >= 0 &&
          bounds.bottom <= window.innerHeight && bounds.right <= window.innerWidth &&
          !opener.current.disabled && !opener.current.closest('[inert]')) {
        opener.current.focus({ preventScroll: true })
      } else focusToolbar('thread' in previous || previous.page === 'list')
      opener.current = null
    }
  }, [view, drawer])

  const target = thread?.current_target
  const revealTarget = useEffectEvent(() => {
    if ((view.page !== 'reveal' && view.page !== 'conversation') || !target) return
    const canvas = previewRegion.current?.getBoundingClientRect()
    if (!canvas || !stage.current) return
    const chrome = Array.from(stage.current.querySelectorAll('[data-reveal-boundary]'), element => element.getBoundingClientRect())
    if (embedded && returnPanel.current) chrome.push(returnPanel.current.getBoundingClientRect())
    const boundaries: RevealBoundary[] = chrome.filter(rect => rect.width && rect.height)
      .map(rect => [(rect.left - canvas.left) / scale, (rect.right - canvas.left) / scale, (rect.top - canvas.top) / scale])
    const panel = drawerElement.current
    if (panel?.open) {
      const { left, right, top } = panel.getBoundingClientRect()
      boundaries.push([(left - canvas.left) / scale, (right - canvas.left) / scale,
        ((phone ? panel.offsetTop : top) - canvas.top) / scale])
    }
    preview.reveal(target, boundaries, thread?.current_revision === revision, view.page === 'conversation')
  })
  useLayoutEffect(() => {
    if ((!embedded || embedded.panelOpen) && ready) revealTarget()
  }, [embedded?.panelOpen, scale, view, locate, target && JSON.stringify(target), thread?.current_revision, revision, preview.sessionId, ready, phone, size])

  useLayoutEffect(() => {
    if (!account && !embedded) return
    if (!enabled) {
      if (inspecting) preview.changeMode('browse', false)
      return
    }
    if (!canWrite && (inspecting || view.page === 'compose' || view.page === 'pick-draft')) {
      preview.changeMode('browse', false)
      setView({ page: 'closed' })
    } else if (!canManageThreads && (view.page === 'replace' || view.page === 'pick-replacement')) {
      preview.changeMode('browse', false)
      setView({ page: 'conversation', thread: view.thread })
    }
    if (!canManageAccess && managingAccess) {
      setManagingAccess(false)
      optionsButton.current?.focus({ preventScroll: true })
    }
  }, [account, embedded, enabled, canWrite, canManageThreads, canManageAccess, inspecting, managingAccess, preview, view])

  useLayoutEffect(() => {
    if (!enabled || !review || !selected) return
    if (!thread) {
      if (view.page === 'pick-replacement') preview.changeMode('browse', false)
      setView({ page: 'list' })
      setNotice('Thread was deleted.')
    } else if (view.page === 'delete' && !canDelete(thread, view.input, canWrite, canDeleteThread)) {
      setView({ page: 'conversation', thread: selected })
    }
  }, [enabled, review, selected, thread, view, canWrite, canDeleteThread, preview])

  function focusToolbar(preferThreads: boolean) {
    const control = !controlsOpen ? expandButton.current :
      preferThreads || !canPick ? threadsButton.current : inspectButton.current
    if (control) control.focus({ preventScroll: true })
    else embedded?.fallbackFocus()
  }

  function rememberList() {
    if (view.page === 'list' && list.current) listScroll.current = list.current.scrollTop
  }

  function openThread(thread: Thread, button?: HTMLButtonElement) {
    rememberList()
    if (view.page === 'closed' || view.page === 'reveal' || button?.hasAttribute('data-thread-pin')) opener.current = button ?? null
    embedded?.onOpenPanel()
    embedded?.onReveal(phone)
    preview.changeMode('browse', false)
    setExpanded(true)
    if (phone) setSize('medium')
    setView({ page: 'conversation', thread: thread.thread })
    setNotice('')
  }

  function openList() {
    embedded?.onOpenPanel()
    if (!drawer && view.page === 'closed') opener.current = threadsButton.current
    if (view.page === 'reveal' || view.page === 'conversation') focusRow.current = view.thread
    preview.changeMode('browse', false)
    setExpanded(true)
    setView({ page: 'list' })
    setNotice('')
  }

  function closeDrawer() {
    rememberList()
    preview.changeMode('browse', false)
    setView({ page: 'closed' })
    embedded?.onClosePanel()
  }

  function finishInspect() {
    if (view.page === 'pick-replacement') setView({ page: 'replace', thread: view.thread })
    else if (view.page === 'pick-draft') {
      preview.changeMode('browse', false, validPick?.capture)
      setNotice('')
      setView({ page: 'compose' })
    } else inspectButton.current?.focus({ preventScroll: true })
  }

  function changeTarget(next: 'browse' | 'element' = isRangePick ? 'browse' : 'element') {
    if (!canPick) return
    setExpanded(true)
    setView({ page: 'pick-draft' })
    setNotice('')
    preview.changeMode(next, true)
  }

  function startInspect() {
    if (!canPick) return
    rememberList()
    opener.current = inspectButton.current
    setNotice('')
    if (view.page !== 'closed' && view.page !== 'pick-draft') setView({ page: 'closed' })
    preview.changeMode('element')
  }

  function toggleInspect() {
    if (preview.mode === 'text') preview.changeMode('element')
    else if (inspecting) {
      preview.changeMode('browse', false)
      finishInspect()
    } else if (view.page === 'compose') {
      if (isRangePick) changeTarget('element')
      else closeDrawer()
    } else startInspect()
  }

  function openComment(target: Target | null, captureId?: string) {
    if (!canPick || !target || !revision) return
    const capture: DraftCapture | undefined = captureId ? {
      id: captureId, kind: view.page === 'pick-replacement' ? 'replacement' : 'comment',
    } : undefined
    setNotice('')
    if (view.page === 'pick-replacement') {
      if (!canManageThreads) return
      setReplacement({ target, revision })
      setView({ page: 'replace', thread: view.thread })
    } else {
      setPick({ target, revision, capture })
      composer.resetTarget()
      opener.current = inspectButton.current
      focusComment.current = true
      embedded?.onOpenPanel()
      setView({ page: 'compose' })
    }
    preview.changeMode('browse', false, capture)
  }

  function startReplacement(thread: Thread) {
    if (!canPick || !canManageThreads) return
    setReplacement(null)
    setNotice('')
    setView({ page: 'pick-replacement', thread: thread.thread })
    preview.changeMode('element')
  }

  async function confirmAttachment(thread: Thread) {
    if (!validReplacement || mutation.current || !ready || !canManageThreads) return
    mutation.current = true
    let saved = false
    embedded?.onWrite('pending')
    setPending(true)
    try {
      const response = await write('/threads/' + encodeURIComponent(thread.thread) + '/attach', validReplacement)
      if (response.status === 409) {
        if (priorView.current.page === 'replace') preview.changeMode('browse', false)
        setReplacement(null)
        setNotice(pickPrompt)
      } else if (response.ok) {
        setReplacement(null)
        saved = true
        setNotice('Replacement saved.')
        setView(previous => previous.page === 'replace' && previous.thread === thread.thread
          ? { page: 'conversation', thread: thread.thread } : previous)
      } else throw Error()
      await refresh().catch(reportUnavailable)
    } catch {
      setNotice('Could not confirm replacement.')
    } finally {
      embedded?.onWrite(saved ? 'saved' : 'failed')
      mutation.current = false
      setPending(false)
    }
  }

  async function lifecycle(thread: Thread, action: Filter, undoVersion?: number) {
    if (mutation.current || !canManageThreads) return
    mutation.current = true
    let saved = false
    embedded?.onWrite('pending')
    setPending(true)
    try {
      const response = await write('/threads/' + encodeURIComponent(thread.thread) +
        (action === 'resolved' ? '/resolve' : '/reopen'), { name, if_status_version: undoVersion })
      if (response.status === 409 && undoVersion !== undefined) {
        setUndo(undefined)
        setNotice('Thread status changed.')
        await refresh().catch(reportUnavailable)
        return
      }
      if (!response.ok) throw Error()
      const receipt: unknown = await response.json()
      if (!isRecord(receipt) || receipt.lifecycle !== action || typeof receipt.updated_at !== 'string') throw Error()
      saved = true
      setUndo(undoVersion === undefined && receipt.changed === true &&
        typeof receipt.status_version === 'number' && Number.isSafeInteger(receipt.status_version)
        ? { thread: thread.thread, previous: thread.lifecycle, current: action, version: receipt.status_version }
        : undefined)
      setNotice(action === 'resolved' ? 'Thread resolved.' : 'Thread reopened.')
      await refresh().catch(reportUnavailable)
    } catch {
      setNotice('Could not update the thread.')
    } finally {
      embedded?.onWrite(saved ? 'saved' : 'failed')
      mutation.current = false
      setPending(false)
    }
  }

  async function deleteContent(thread: Thread, input: ReviewDeletion) {
    if (mutation.current || !canDelete(thread, input, canWrite, canDeleteThread)) return
    mutation.current = true
    let saved = false
    embedded?.onWrite('pending')
    setPending(true)
    setNotice('')
    try {
      const response = await write('/threads/' + encodeURIComponent(thread.thread) + '/delete', input)
      if (response.status === 409) {
        setNotice('The conversation changed. Check the message count and try again.')
        await refresh().catch(reportUnavailable)
        return
      }
      if (response.status === 403 || response.status === 404) {
        setNotice(response.status === 403 ? 'You no longer have permission to delete this.' : 'This message or thread was deleted.')
        await refresh().catch(reportUnavailable)
        return
      }
      if (!response.ok) throw Error()
      saved = true
      if (input.kind === 'thread') setUndo(current => current?.thread === thread.thread ? undefined : current)
      setView(current => current.page === 'delete' && current.input === input
        ? input.kind === 'thread' ? { page: 'list' } : { page: 'conversation', thread: thread.thread }
        : current)
      setNotice(input.kind === 'thread' ? 'Thread deleted.' : 'Message deleted.')
      await refresh().catch(reportUnavailable)
    } catch {
      setNotice('Could not confirm deletion. Try again.')
    } finally {
      embedded?.onWrite(saved ? 'saved' : 'failed')
      mutation.current = false
      setPending(false)
    }
  }

  function confirmDelete(thread: Thread, input: ReviewDeletion) {
    setNotice('')
    const scrollTop = drawerElement.current?.querySelector('.inbox-content')?.scrollTop ?? 0
    setView({ page: 'delete', thread: thread.thread, input, scrollTop })
  }

  function goBack() {
    if (view.page === 'conversation' && embedded?.onReturn()) {
      closeDrawer()
      return
    }
    if ((view.page === 'replace' || view.page === 'delete') && thread) {
      setReplacement(null)
      setNotice('')
      setView({ page: 'conversation', thread: thread.thread })
    } else openList()
  }

  const pane = review && view.page === 'list' ? {
    page: 'list' as const, filter, query, threads: numbered, scrollRef: list,
    onFilter: (next: Filter) => {
      if (next === filter) return
      setFilter(next)
      if (list.current) list.current.scrollTop = listScroll.current = 0
    },
    onQuery: (next: string) => {
      setQuery(next)
      if (list.current) list.current.scrollTop = listScroll.current = 0
    },
    onOpen: openThread,
  } : view.page === 'compose' ? {
    page: 'compose' as const, composer, onPick: () => changeTarget(),
  } : view.page === 'replace' && thread ? {
    page: 'replace' as const, thread, pick: validReplacement, pending, canPick,
    onPick: () => startReplacement(thread), onConfirm: () => void confirmAttachment(thread),
  } : view.page === 'delete' && thread ? {
    page: 'delete' as const, count: view.input.kind === 'thread' ? view.input.message_count : undefined, pending,
    onCancel: goBack,
    onConfirm: () => void deleteContent(thread, view.input),
  } : view.page === 'conversation' && review && thread ? {
    page: 'conversation' as const, thread, replies, pending, canReplace: canPick && canManageThreads,
    onReveal: () => {
      embedded?.onReveal(false)
      if (embedded && !phone) setLocate(current => current + 1)
      else {
        preview.changeMode('browse', false)
        setView({ page: 'reveal', thread: thread.thread })
      }
    },
    onReplace: () => startReplacement(thread),
    onLifecycle: () => void lifecycle(thread, thread.lifecycle === 'open' ? 'resolved' : 'open'),
    onDeleteThread: canDeleteThread ? () => confirmDelete(thread, { kind: 'thread', message_count: thread.replies.length + 1 }) : undefined,
    onDeleteMessage: canWrite ? (id?: string) => confirmDelete(thread, id ? { kind: 'reply', id } : { kind: 'comment' }) : undefined,
  } : null

  function onKeyDown(event: React.KeyboardEvent) {
    if (embedded && event.key !== 'Escape' && event.target instanceof Element && event.target.closest('[data-ui]')) {
      event.stopPropagation()
    }
    if (event.defaultPrevented || showIdentity || submission.open || managingAccess || connections.open) return
    if (activateSelection && event.key.toLowerCase() === 'm' && event.altKey &&
        (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.repeat && !event.nativeEvent.isComposing &&
        event.target instanceof Element && event.target.closest('[data-ui]') &&
        !event.target.closest('input,textarea,select,[contenteditable]')) {
      event.preventDefault()
      activateSelection()
      return
    }
    if (event.key !== 'Escape') return
    if (inspecting || view.page === 'pick-draft') {
      event.preventDefault()
      preview.changeMode('browse', false)
      finishInspect()
    } else if (view.page === 'delete') {
      event.preventDefault()
      goBack()
    } else if (view.page !== 'closed' && (!embedded || embedded.panelOpen)) {
      event.preventDefault()
      closeDrawer()
    } else if (embedded?.onExitFocus) {
      event.preventDefault()
      embedded.onExitFocus()
    } else if (controlsOpen) {
      event.preventDefault()
      setExpanded(false)
      expandButton.current?.focus({ preventScroll: true })
    }
  }

  const feedback = (notice || canUndo || account?.signOutError) && <div data-ui data-review-occluder={!phone || !drawer || undefined}
    className={'review-feedback flex max-w-full items-center gap-1 border border-solid border-border bg-panel px-2.5 text-detail ' +
      (phone && drawer ? 'shrink-0 border-x-0 ' + (view.page === 'conversation' ? 'border-b-0' : 'border-t-0') :
        'absolute top-2 left-1/2 z-[6] w-max max-w-[calc(100%-16px)] -translate-x-1/2 rounded-surface shadow-lift')}>
    <span role="status" className="py-2 [overflow-wrap:anywhere]">{account?.signOutError ? 'Could not sign out. Try again.' : notice || (undo?.current === 'resolved' ? 'Thread resolved.' : 'Thread reopened.')}</span>
    {canUndo && <Button disabled={pending} onClick={() => void lifecycle(undoThread, undo.previous, undo.version)}>Undo</Button>}
  </div>

  function panel(node: ReactNode) {
    return embedded?.overlay ? createPortal(node, embedded.overlay) : node
  }

  const panelStyle = embedded ? { '--review-panel-right': embedded.panelRight + 'px' } as CSSProperties : undefined
  const notificationCenter = <NotificationCenter notifications={notifications} review={review?.review}
    toolbar={{ phone, expanded: controlsOpen }}
    onThread={item => {
      const target = review?.threads.find(thread => thread.thread === item.thread)
      if (target) {
        setFilter(target.lifecycle)
        openThread(target)
        history.replaceState(null, '', location.pathname + '?thread=' + encodeURIComponent(item.thread))
      } else {
        location.assign(location.pathname + '?thread=' + encodeURIComponent(item.thread))
      }
    }} />
  const Stage = embedded ? 'div' : 'main'
  const returnAction = (!embedded || embedded.panelOpen) && (view.page === 'reveal' || view.page === 'pick-replacement' || view.page === 'pick-draft') && panel(<div ref={returnPanel}
        data-ui data-review-occluder data-reveal-boundary
        style={panelStyle} className={'pointer-events-auto absolute right-[max(22px,env(safe-area-inset-right))] z-[4] flex max-w-[calc(100%-24px)] flex-wrap items-center gap-1 rounded-surface border border-solid border-border bg-panel px-1 text-detail shadow-lift phone:right-3 ' +
          (embedded ? 'bottom-[max(84px,calc(64px+env(safe-area-inset-bottom)))] phone:bottom-16' : 'bottom-full mb-2')}>
        {view.page === 'reveal' && preview.attachment && <span role="status" className="max-w-64 py-1.5 px-1.5 text-muted">
          {preview.attachment}
        </span>}
        {view.page === 'pick-draft' && <span role="status" className="px-1.5 py-1.5 text-muted">
          {preview.mode === 'element' ? 'Select an element' : 'Select new text'}
        </span>}
        <Button ref={returnButton} onClick={() => {
          if (view.page === 'reveal' || view.page === 'pick-replacement') {
            if (view.page === 'reveal') embedded?.onReveal(phone)
            preview.changeMode('browse', false)
            setView({ page: 'conversation', thread: view.thread })
          } else if (view.page === 'pick-draft') finishInspect()
        }}>{view.page === 'reveal' ? 'Back to thread' : view.page === 'pick-draft' ? 'Cancel change' : 'Cancel replacement'}</Button>
      </div>)
  const toolbar = (showToolbar || connect) && <div key="review-tools" className="review-dock" data-expanded={controlsOpen} data-connections={!!connect || undefined}>
    {!embedded && returnAction}
    <ReviewToolbar hidden={mobile.hidden} bridge={preview} phone={phone} expanded={controlsOpen} revision={revision}
      mobileOptions={mobile.menu} notifications={!embedded && notifications.feed ? notificationCenter : undefined}
      inspectButton={inspectButton} expandButton={expandButton}
      connections={connect && { online, open: connections.open, button: connectionsButton, onOpen: connections.show }}
      threadsButton={threadsButton} optionsButton={optionsButton} shareButton={shareButton} drawer={threadsOpen}
      composing={!phone && view.page === 'compose' && !isRangePick}
      openCount={numbered.filter(({ thread }) => thread.lifecycle === 'open').length}
      account={account}
      embedded={embedded && { toolsId: embeddedId + '-tools', inboxId: inboxId!, review: review?.review ?? '',
        readonly: !canWrite }}
      role={review?.role}
      canManageAccess={canManageAccess}
      transfer={!embedded && currentReview?.transfer_available ? {
        readOnly: !!review?.transfer_read_only,
        open: () => { closeDrawer(); identity.setEditing(false); setTransferOpen(true) },
      } : undefined}
      onAccess={() => {
        if (view.page !== 'closed' || inspecting) closeDrawer()
        setManagingAccess(true)
      }}
      canWrite={canWrite} canSubmit={!!submissionScope} canPick={canPick} hasDraft={canWrite && draftAvailable && view.page !== 'compose' && view.page !== 'pick-draft'}
      onTour={!embedded && !transferOpen && ready ? tour.start : undefined}
      onExpand={() => {
        identity.setEditing(false)
        if (controlsOpen) {
          if (view.page !== 'closed' || inspecting) closeDrawer()
          opener.current = null
          expandButton.current?.focus({ preventScroll: true })
        } else focusExpanded.current = true
        setExpanded(!controlsOpen)
      }}
      onThreads={() => { if (threadsOpen) closeDrawer(); else openList() }}
      onIdentity={() => {
        nameOpener.current = optionsButton.current
        if (view.page !== 'closed' || inspecting) closeDrawer()
        identity.setEditing(true)
      }}
      onInspect={toggleInspect}
      selectionAction={selectionBox ? undefined : selectionButton}
      onText={() => preview.changeMode(preview.mode === 'text' ? 'element' : 'text')}
      onResume={() => {
        rememberList()
        preview.changeMode('browse', false, validPick?.capture)
        embedded?.onOpenPanel()
        setView({ page: 'compose' })
      }} />
  </div>
  return <div data-surface="review" ref={shell} className={'review-shell' + (embedded ? ' review-embedded' : '')}>
    <Stage ref={element => { stage.current = element }} className="review-stage relative isolate min-h-0 flex-1" onKeyDown={onKeyDown}
      style={transferOpen ? phone ? { gridTemplateRows: 'auto minmax(0,1fr)' } : { gridTemplateColumns: 'minmax(0,1fr) minmax(340px,400px)' } : undefined}>
      {connect && toolbar}
      <section aria-label="Artifact canvas"
        className="review-canvas flex min-h-0 min-w-0 flex-col overflow-hidden bg-field"
        style={transferOpen && phone ? { gridArea: '2 / 1' } : undefined}>
        {!embedded && (transferOpen || hosted || currentReview?.transfer_read_only || historical) &&
          (currentReview?.history?.length ?? 0) > 1 && <div data-ui className="flex shrink-0 flex-wrap items-center gap-2 border-0 border-b border-solid border-border bg-panel px-3 py-2 text-xs text-muted">
          <Select aria-label="Preview revision"
            value={historical?.revision ?? currentReview?.revision} onChange={event => {
              closeDrawer()
              setHistoryRevision(event.target.value === defaultRevision ? undefined : event.target.value)
            }}>
            {currentReview?.history?.map((entry, index) => <option key={entry.revision} value={entry.revision}>Revision {index + 1}{entry.revision === currentReview.latest_published_revision ? ' · Published copy' : entry.revision === currentReview.revision ? currentReview.transfer_read_only ? ' · Transferred' : ' · Current' : ''}</option>)}
          </Select>
          <span>{publishedCopy ? 'Published from this computer' : historical ? 'Original snapshot' : currentReview?.transfer_read_only ? 'Transferred snapshot' : 'Current revision'}</span>
        </div>}
        <div ref={previewRegion} className="relative min-h-0 flex-1">
          <ArtifactPreview src={previewSrc} title={embedded?.title} inactive={!!embedded && !embedded.active && !inspecting}
            bridge={preview} threads={numbered} activeThread={selected} attachmentOutline={preview.attachmentOutline}
            space={space} scale={scale} showPins={(controlsOpen || !!embedded?.showPins) && !inspecting &&
              !(drawer && (view.page === 'compose' || view.page === 'replace'))}
            selectionAction={selectionBox ? { box: selectionBox, button: selectionButton } : undefined}
            onOpenThread={openThread} onPinLost={() => focusToolbar(true)} />
        </div>
      </section>
      {transferOpen && currentReview?.transfer_available &&
        <TransferPanel phone={phone} onClose={() => setTransferOpen(false)} onChanged={() => refresh()} />}
      {enabled && !transferOpen && <div data-ui data-review-occluder={status !== 'Ready' || !!accessNotice || undefined}
        className={status === 'Ready' && !accessNotice ? 'sr-only' :
          'absolute top-[calc(env(safe-area-inset-top)+20px)] z-[4] flex flex-wrap items-center gap-x-2 rounded-surface border border-solid border-border bg-panel px-3 text-xs text-muted shadow-lift [overflow-wrap:anywhere] ' +
          'right-[calc(env(safe-area-inset-right)+20px)] max-w-[calc(100%-40px-env(safe-area-inset-right))]'}>
        <span role="status" className="py-2">{status}</span>
        {accessNotice && <span className="py-2">{accessNotice}</span>}
        {recoverPreview && <Button className="text-sm" onClick={() => {
          preview.reload()
          focusToolbar(true)
        }}>{preview.closed ? 'Open preview' : 'Retry preview'}</Button>}
      </div>}
      {mobile.feedback}
      {submissionScope && <FormSubmissionDialog submission={submission} container={shell} frame={preview.frame} phone={phone} />}
      {enabled && <DisplayNameDialog open={showIdentity} name={identity.name} container={shell}
        finalFocus={() => {
          const control = nameOpener.current ?? (controlsOpen ? optionsButton.current : connectionsButton.current ?? expandButton.current)
          nameOpener.current = null
          return control
        }}
        onSave={identity.save} onClose={() => identity.setEditing(false)} />}
      {embedded && returnAction}
      {enabled && (!phone || !drawer) && feedback}
      {!connect && toolbar}
      {!embedded && !mobile.hidden && !transferOpen && tour.phase !== 'off' && ready && !showIdentity && !managingAccess && !connections.open &&
        !submission.open && !state.access && (tour.phase === 'active' || !drawer && !inspecting) &&
        <ReviewTour tour={tour} expanded={controlsOpen} inspecting={inspecting} page={view.page}
          canWrite={canWrite} canSend={composer.canSendToAgent} canResolve={canManageThreads} />}
      {connect && <ConnectionsDialog key={connections.scope} connections={connections} container={shell} trigger={connectionsButton} />}
      {drawer && pane && panel(<ThreadPanel reviewMute={review && notifications.feed ? <ReviewMuteButton notifications={notifications} review={review.review} /> : undefined} pane={pane} size={size} modal={phone} id={inboxId} style={panelStyle}
        number={numbered.find(({ thread }) => thread.thread === selected)?.number}
        agentRequest={canWrite && selected === embedded?.agentRequest?.thread ? embedded?.agentRequest?.editor : undefined}
        requestStatus={pane.page === 'conversation' ? embedded?.reviewRequestStatus?.(pane.thread.thread) : undefined}
        onSend={canWrite ? embedded?.onSendReview : undefined}
        feedback={phone && feedback} drawerRef={drawerElement} headingRef={heading} geometry={preview.geometry}
        canWrite={canWrite} canManageThreads={canManageThreads} onBack={goBack} onClose={closeDrawer} onSize={setSize} />)}
      {account && canManageAccess && managingAccess && review && <ManageAccess account={account} phone={phone}
        title={review.title ?? 'Review'} revision={review.revision} onAccessChanged={() => { void refresh().catch(() => {}) }}
        onClose={() => {
          setManagingAccess(false)
          requestAnimationFrame(() => (shareButton.current ?? optionsButton.current)?.focus({ preventScroll: true }))
        }} />}
    </Stage>
  </div>
}

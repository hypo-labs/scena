import { useState, useRef, useCallback, useEffect, useEffectEvent, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { Menu } from '@base-ui/react/menu'
import { Ellipsis, ExternalLink, Maximize2, MessageSquarePlus, MousePointerClick } from 'lucide-react'
import { DeleteResourceItem, type DeleteResource } from '../ui/delete-resource'
import { menuItem, menuPopup } from '../ui/menu'
import { buttonClass } from '../ui/review-controls'
import { authenticated } from '../access/hosted-api'
import type { Role, Session } from '../access/hosted-api'
import type { BoardReviewSync } from '../review/board-review-sync'
import { ReviewSurface } from '../review/review-app'
import { hosted, useReview } from '../review/use-review'
import type { Snapshot, WriteProgress } from '../review/use-review'
import { intersects } from './geometry'
import type { Bounds, CanvasObject } from './model'
import { zoomStyle } from './zoom-style'
import { useObjectLayer } from './layers'
import { boardReviewHeaders, local, shared } from './share'
import { handoffKey, markPendingHandoff, ResumeHandoff } from './send-to-agent'
import './review-embed.css'

const actionSize = 44
const labelHeight = 46
const tinyActionOffset = 19

function labelPlacement(visible: Bounds, viewport: Bounds, scale: number, x: number, width: number, neighbors: Bounds[], frame?: Bounds) {
  const tiny = width < actionSize
  const offset = tiny ? tinyActionOffset / scale : 0
  const height = labelHeight / scale + offset
  const w = Math.max(width, actionSize) / scale
  const left = Math.min(x, viewport.x + viewport.w - w)
  const frameTitle = frame && { x: frame.x, y: frame.y - 32 / scale, w: Math.min(frame.w, 320 / scale), h: 32 / scale }
  const blocked = (y: number, clearance = 0) => {
    if (y < viewport.y || y + height > viewport.y + viewport.h) return true
    const overlaps = (other: Bounds, extra: number) => left < other.x + other.w && left + w > other.x &&
      y < other.y + other.h && y + height + extra > other.y
    return (frameTitle && overlaps(frameTitle, 0)) || neighbors.some(other => other !== visible && overlaps(other, clearance))
  }
  const above = visible.y - height
  const below = visible.y + visible.h
  if (!blocked(above)) return { placement: 'above', top: above + offset }
  // Keep room above the next card for its header as well.
  if (!blocked(below, (labelHeight + tinyActionOffset) / scale)) return { placement: 'below', top: below }
  return { placement: 'inside', top: Math.max(visible.y, viewport.y) }
}

const reviewLabel = 'Open artifact review'
export type ArtifactStatus = { phase: 'loading' | 'ready' | 'unavailable' | 'deferred', revision?: string, displayedRevision?: string }

export function ArtifactCard({ actionSlot, object, bounds, viewport, focusMode, capture, viewOnly, active, selected, boardId, boardRole, scale, session, clipped, frame, neighbors, reads,
  commentRequest, reviewPanel, showTinyActions, onActivate, onFocus, onExitFocus, onFallbackFocus, onComment, onPhase, onSnapshot,
  onSendReview, agentRequest, reviewRequestStatus, onDelete, children }: {
  actionSlot: HTMLDivElement | null
  object: CanvasObject
  bounds: Bounds
  viewport: Bounds
  focusMode: boolean
  reads: BoardReviewSync<Snapshot>
  capture: boolean
  viewOnly: boolean
  active: boolean
  selected: boolean
  boardId: string
  boardRole?: Role
  scale: number
  session?: Session
  clipped?: Bounds | null
  frame?: Bounds
  neighbors: Bounds[]
  commentRequest?: string
  reviewPanel: {
    onTourPost?: () => void
    onTourInspect?: (inspecting: boolean) => void
    onWrite: WriteProgress
    open: boolean
    request?: { thread: string, nonce: string }
    overlay: HTMLDivElement | null
    inbox: boolean
    onOpen: () => void
    onClose: () => void
    onReveal: (peekUnderDrawer: boolean) => void
    onReturn: () => boolean
  }
  onActivate: () => void
  showTinyActions: boolean
  onFocus: (restoreFocus: () => boolean) => void
  onExitFocus?: () => void
  onFallbackFocus: () => void
  onComment?: () => void
  onDelete?: (resource: DeleteResource) => void
  onSendReview?: (thread: string, opener?: HTMLButtonElement, automatic?: boolean) => void
  agentRequest?: { thread: string, editor: React.ReactNode }
  reviewRequestStatus?: (thread: string) => React.ReactNode
  onPhase: (id: string, status: ArtifactStatus) => void
  onSnapshot: (id: string, snapshot?: Snapshot) => void
  children?: React.ReactNode
}) {
  const [status, setStatus] = useState<ArtifactStatus>({ phase: 'loading' })
  const [visited, setVisited] = useState(false)
  const interact = useRef<HTMLButtonElement>(null)
  const focusButton = useRef<HTMLButtonElement>(null)
  const actionMenu = useRef<HTMLButtonElement>(null)
  const observations = useRef<((data: unknown) => void) | null>(null)
  const headers = useCallback(() => boardReviewHeaders(boardId, object.review ?? ''), [boardId, object.review])
  const inView = !focusMode && clipped !== null && intersects(clipped ?? bounds, viewport)
  const detailed = inView && (scale >= .01 || bounds.w * scale >= 48 && bounds.h * scale >= 32)
  const showPreview = capture || active || visited || detailed
  useLayoutEffect(() => {
    if (!visited && (active || detailed)) setVisited(true)
  }, [visited, active, detailed])
  const priority = capture ? 'capture' : active || reviewPanel.open ? 'active' : detailed || reviewPanel.inbox ? 'visible' : 'offscreen'
  const state = useReview(data => observations.current?.(data), session, {
    id: boardId, review: object.review ?? '', headers, shared, capture, active: active || reviewPanel.open, priority, reads,
    readKey: capture && authenticated ? 'capture:' + object.id : object.review ?? '',
  })
  const review = state.review
  const authorized = !local || (review?.local_write ?? !!headers().Authorization)
  const phase = !showPreview ? 'deferred' : status.phase
  const reportSnapshot = useEffectEvent(() => {
    if (!capture) onSnapshot(object.id, state.access || state.connection ? undefined : review)
  })
  useEffect(() => { reportSnapshot() }, [review, state.access, state.connection])
  const reportPhase = useEffectEvent(() => onPhase(object.id, { phase, revision: status.revision }))
  useEffect(() => { reportPhase() }, [phase, status.revision])
  const title = review?.title || object.text || 'HTML preview'
  const allowed = hosted && session ? review?.capabilities?.comment === true : boardRole === 'editor' || boardRole === 'commenter'
  const canComment = !capture && !viewOnly && allowed && !!review && !review.transfer_read_only && authorized
  const deliveryKey = (thread: string) => handoffKey(boardId, session?.user.id, { review: object.review!, thread }, [object.id])
  const canManageThreads = !viewOnly && (hosted && session ? review?.capabilities?.edit === true : authorized && boardRole === 'editor')
  const left = (clipped?.x ?? bounds.x) - bounds.x
  const top = (clipped?.y ?? bounds.y) - bounds.y
  const spaceAtLeft = (bounds.x - viewport.x) * scale
  const spaceAtRight = (viewport.x + viewport.w - bounds.x - bounds.w) * scale
  const panelWidth = Math.min(342, viewport.w * scale - 24)
  const panelRight = focusMode ? 22 : spaceAtRight >= spaceAtLeft ? spaceAtRight - panelWidth - 10 :
    viewport.w * scale - spaceAtLeft + 10
  const visible = clipped ?? bounds
  const labelLeft = Math.max(visible.x, viewport.x)
  const labelRight = Math.min(visible.x + visible.w, viewport.x + viewport.w)
  const labelWidth = (labelRight - labelLeft) * scale
  const tiny = labelWidth < actionSize
  const label = inView && labelWidth > 0 && (scale >= .01 || selected || active || labelWidth >= 48) ? labelPlacement(visible, viewport, scale, labelLeft, labelWidth, neighbors, frame) : undefined
  const canDelete = !viewOnly && !shared && !!review && !!onDelete && (!session || review.capabilities?.manage_access === true)
  const compact = labelWidth < 248
  const previewLabel = active ? 'Exit preview' : 'Interact with preview'
  const reviewHref = object.review && !shared ? '/reviews/' + encodeURIComponent(object.review) : undefined
  const ready = phase === 'ready'
  function restoreCardFocus(button: HTMLButtonElement | null) {
    const control = button?.getClientRects().length ? button : actionMenu.current
    if (!control?.getClientRects().length || control.disabled) return false
    control.focus({ preventScroll: true })
    return document.activeElement === control
  }
  function focusArtifact() {
    onFocus(() => restoreCardFocus(focusButton.current))
  }
  const focusedAction = useRef<HTMLElement | null>(null)
  const restoreAfterToggle = useRef(false)
  function togglePreview() {
    restoreAfterToggle.current = true
    onActivate()
  }
  useLayoutEffect(() => {
    // Zoom can replace the focused button with a menu, or move the menu into the header.
    const previous = focusedAction.current
    const detached = previous && !previous.isConnected
    if (detached) focusedAction.current = null
    if (!restoreAfterToggle.current && !(detached && document.activeElement === document.body)) return
    restoreAfterToggle.current = false
    if (!restoreCardFocus(interact.current)) onFallbackFocus()
  })
  const actions = [
    ...(onComment ? [{ id: 'comment', label: 'Comment on artifact', Icon: MessageSquarePlus, disabled: !canComment || !ready, run: onComment }] : []),
    { id: 'interact', label: previewLabel, Icon: MousePointerClick, disabled: !ready, run: togglePreview, pressed: active, ref: interact },
    { id: 'focus', label: 'Focus artifact', Icon: Maximize2, disabled: !ready, run: focusArtifact, ref: focusButton },
  ]
  // Keep the entire interactive iframe reachable if neither edge has room.
  const inHeader = active && label?.placement === 'inside' && actionSlot
  const menu = (compact || inHeader || canDelete) && <Menu.Root>
    <Menu.Trigger data-tour={compact && canComment && ready ? 'artifact' : undefined} ref={actionMenu} onFocus={event => { focusedAction.current = event.currentTarget }}
      className={buttonClass + ' canvas-artifact-menu'} data-ui
      style={tiny && !inHeader ? { left: Math.min(0, (viewport.x + viewport.w - labelLeft) * scale - actionSize) } : undefined}
      aria-label={'Artifact actions for ' + title} title={'Artifact actions for ' + title}>
      <Ellipsis aria-hidden="true" />
    </Menu.Trigger>
    <Menu.Portal><Menu.Positioner data-ui side="bottom" align="end" sideOffset={4} className="z-20">
      <Menu.Popup className={menuPopup}>
        <Menu.Group>
          <Menu.GroupLabel className="px-2.5 pt-1 pb-1.5 font-semibold text-muted">{title}</Menu.GroupLabel>
          {(compact || inHeader) && actions.map(({ id, label, Icon, disabled, run }) => <Menu.Item key={id} className={menuItem + ' gap-2'}
            disabled={disabled} onClick={run}><Icon aria-hidden="true" size={16} />{label}</Menu.Item>)}
          {(compact || inHeader) && reviewHref && <Menu.LinkItem className={menuItem + ' gap-2 no-underline text-ink'} href={reviewHref}
            target="_blank" rel="noopener noreferrer"><ExternalLink aria-hidden="true" size={16} />{reviewLabel}</Menu.LinkItem>}
          {canDelete && object.review && <DeleteResourceItem kind="artifact" onClick={() => onDelete?.({ kind: 'artifact', id: object.review!, title })} />}
        </Menu.Group>
      </Menu.Popup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>
  const layer = useObjectLayer(object.id)
  return <article className="canvas-object canvas-artifact" data-object={object.id} data-kind="artifact" data-review={object.review} data-revision={review?.revision}
    data-selected={selected || undefined} data-active={active || undefined}
    style={{ ...zoomStyle(scale), zIndex: active && layer !== undefined ? 8193 : layer, left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, visibility: clipped === null ? 'hidden' : undefined }}>
    {!capture && label && (inHeader ? createPortal(menu, inHeader) : <header className="canvas-artifact-label" data-tiny={tiny || undefined} data-placement={label.placement}
      onFocus={event => { if (event.currentTarget.contains(event.target)) focusedAction.current = event.target }}
      data-show-actions={active || showTinyActions || undefined}
      style={{ left: labelLeft - bounds.x, top: label.top - bounds.y, width: labelWidth, height: labelHeight }}>
      <span title={title}>{title}</span>
      {compact ? menu : <>
        {actions.map(({ id, label, Icon, disabled, run, pressed, ref }) => <button key={id}
          ref={ref} data-tour={id === 'comment' && !disabled ? 'artifact' : undefined} className={buttonClass} type="button" data-ui aria-label={label} title={label}
          disabled={disabled} aria-pressed={pressed} onClick={run}><Icon aria-hidden="true" /></button>)}
        {canDelete && menu}
        {reviewHref && <a className={buttonClass} data-ui href={reviewHref} target="_blank"
          rel="noopener noreferrer" aria-label={reviewLabel} title={reviewLabel}><ExternalLink aria-hidden="true" /></a>}
      </>}
    </header>)}
    <div className="canvas-artifact-clip" style={clipped ? { left, top, width: clipped.w, height: clipped.h, overflow: 'hidden' } : undefined}>
      <div className="canvas-artifact-viewport" style={clipped ? { left: -left, top: -top, width: bounds.w, height: bounds.h } : undefined}>
        {showPreview && <ReviewSurface state={state} onObserve={observations} embedded={{
          onTourPost: reviewPanel.onTourPost, onTourInspect: reviewPanel.onTourInspect,
          onWrite: reviewPanel.onWrite, boardId, id: object.id, active: active && !capture, shared, session, title, canWrite: canComment, canManageThreads,
          commentRequest, scale, onSendReview, agentRequest,
          onHandoffPosted: thread => markPendingHandoff(deliveryKey(thread)),
          reviewRequestStatus: thread => <>
            {canComment && onSendReview && agentRequest?.thread !== thread &&
              <ResumeHandoff key={deliveryKey(thread)} storageKey={deliveryKey(thread)} onResume={() => onSendReview(thread)} />}
            {reviewRequestStatus?.(thread)}
          </>,
          showPins: !capture && (!focusMode || active), panelOpen: reviewPanel.open, threadRequest: reviewPanel.request,
          overlay: reviewPanel.overlay, panelRight, onOpenPanel: reviewPanel.onOpen, onClosePanel: reviewPanel.onClose, onReveal: reviewPanel.onReveal,
          onReturn: reviewPanel.onReturn, onExitFocus, fallbackFocus: () => { if (!restoreCardFocus(interact.current)) onFallbackFocus() },
          onPhase: next => {
            setStatus(previous => previous.phase === next && previous.revision === review?.revision
              ? previous : { phase: next, revision: review?.revision })
          },
        }} />}
        {!active && phase !== 'ready' && <div className="canvas-artifact-placeholder" role="status">
          {phase === 'unavailable' ? 'Preview unavailable' : 'Loading preview…'}
        </div>}
        {children}
      </div>
    </div>
  </article>
}

import { useState, useRef, useCallback, useEffect, useEffectEvent, useLayoutEffect } from 'react'
import { ExternalLink, Maximize2, MessageSquarePlus, MousePointerClick } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import { authenticated } from '../access/hosted-api'
import type { Role, Session } from '../access/hosted-api'
import type { BoardReviewSync } from '../review/board-review-sync'
import { ReviewSurface } from '../review/review-app'
import { hosted, useReview } from '../review/use-review'
import type { Snapshot } from '../review/use-review'
import { intersects } from './geometry'
import type { Bounds, CanvasObject } from './model'
import { boardReviewHeaders, local, shared } from './share'
import './review-embed.css'

const reviewLabel = local ? 'Open artifact review (read-only)' : 'Open artifact review'
export type ArtifactStatus = { phase: 'loading' | 'ready' | 'unavailable' | 'deferred', revision?: string, displayedRevision?: string }

export function ArtifactCard({ object, bounds, viewport, focusMode, capture, active, selected, boardId, boardRole, scale, session, clipped, reads,
  commentRequest, reviewPanel, onActivate, onFocus, onExitFocus, onFallbackFocus, onComment, onPhase, onSnapshot,
  onSendReview, agentRequest, reviewRequestStatus, children }: {
  object: CanvasObject
  bounds: Bounds
  viewport: Bounds
  focusMode: boolean
  reads: BoardReviewSync<Snapshot>
  capture: boolean
  active: boolean
  selected: boolean
  boardId: string
  boardRole?: Role
  scale: number
  session?: Session
  clipped?: Bounds | null
  commentRequest?: string
  reviewPanel: {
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
  onFocus: (button: HTMLButtonElement) => void
  onExitFocus?: () => void
  onFallbackFocus: () => void
  onComment?: () => void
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
  const observations = useRef<((data: unknown) => void) | null>(null)
  const headers = useCallback(() => boardReviewHeaders(object.review ?? ''), [object.review])
  const authorized = !local || !!headers().Authorization
  const inView = !focusMode && clipped !== null && intersects(clipped ?? bounds, viewport)
  const showPreview = capture || active || visited || inView
  useLayoutEffect(() => {
    if (!visited && (active || inView)) setVisited(true)
  }, [visited, active, inView])
  const priority = capture ? 'capture' : active || reviewPanel.open ? 'active' : inView || reviewPanel.inbox ? 'visible' : 'offscreen'
  const state = useReview(data => observations.current?.(data), session, {
    id: boardId, review: object.review ?? '', headers, shared, capture, active: active || reviewPanel.open, priority, reads,
    readKey: capture && authenticated ? 'capture:' + object.id : object.review ?? '',
  })
  const review = state.review
  const phase = !showPreview ? 'deferred' : status.phase
  const reportSnapshot = useEffectEvent(() => {
    if (!capture) onSnapshot(object.id, state.access || state.connection ? undefined : review)
  })
  useEffect(() => { reportSnapshot() }, [review, state.access, state.connection])
  const reportPhase = useEffectEvent(() => onPhase(object.id, { phase, revision: status.revision }))
  useEffect(() => { reportPhase() }, [phase, status.revision])
  const title = review?.title || object.text || 'HTML preview'
  const allowed = hosted && session ? review?.capabilities?.comment === true : boardRole === 'editor' || boardRole === 'commenter'
  const canComment = !capture && allowed && !!review && authorized
  const canManageThreads = hosted && session ? review?.capabilities?.edit === true : authorized && boardRole === 'editor'
  const left = (clipped?.x ?? bounds.x) - bounds.x
  const top = (clipped?.y ?? bounds.y) - bounds.y
  const spaceAtLeft = (bounds.x - viewport.x) * scale
  const spaceAtRight = (viewport.x + viewport.w - bounds.x - bounds.w) * scale
  const panelWidth = Math.min(342, viewport.w * scale - 24)
  const panelRight = focusMode ? 22 : spaceAtRight >= spaceAtLeft ? spaceAtRight - panelWidth - 10 :
    viewport.w * scale - spaceAtLeft + 10
  return <article className="canvas-object canvas-artifact" data-object={object.id} data-kind="artifact" data-review={object.review} data-revision={review?.revision}
    data-selected={selected || undefined} data-active={active || undefined}
    style={{ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, visibility: clipped === null ? 'hidden' : undefined }}>
    {!capture && clipped !== null && <header className="canvas-artifact-label"
      style={clipped && { left, bottom: bounds.h - top, width: clipped.w }}>
      <span title={title}>{title}</span>
      {onComment && <button className={buttonClass} type="button" data-ui aria-label="Comment on artifact" title="Comment on artifact"
        disabled={!allowed || phase !== 'ready'} onClick={onComment}><MessageSquarePlus /></button>}
      <button ref={interact} className={buttonClass + ' canvas-interact'} type="button" data-ui
        aria-label={active ? 'Exit preview' : 'Interact with preview'} title={active ? 'Exit preview' : 'Interact with preview'}
        disabled={phase !== 'ready'} aria-pressed={active} onClick={onActivate}>
        <MousePointerClick aria-hidden="true" />
      </button>
      <button className={buttonClass} type="button" data-ui aria-label="Focus artifact" title="Focus artifact" disabled={phase !== 'ready'} onClick={event => onFocus(event.currentTarget)}>
        <Maximize2 />
      </button>
      {object.review && !shared && <a className={buttonClass} data-ui href={'/reviews/' + encodeURIComponent(object.review)} target="_blank"
        rel="noopener noreferrer" aria-label={reviewLabel} title={reviewLabel}><ExternalLink /></a>}
    </header>}
    <div className="canvas-artifact-clip" style={clipped ? { left, top, width: clipped.w, height: clipped.h, overflow: 'hidden' } : undefined}>
      <div className="canvas-artifact-viewport" style={clipped ? { left: -left, top: -top, width: bounds.w, height: bounds.h } : undefined}>
        {showPreview && <ReviewSurface state={state} onObserve={observations} embedded={{
          id: object.id, active: active && !capture, shared, session, title, canWrite: canComment, canManageThreads,
          commentRequest, scale, onSendReview, agentRequest, reviewRequestStatus,
          showPins: !capture && (!focusMode || active), panelOpen: reviewPanel.open, threadRequest: reviewPanel.request,
          overlay: reviewPanel.overlay, panelRight, onOpenPanel: reviewPanel.onOpen, onClosePanel: reviewPanel.onClose, onReveal: reviewPanel.onReveal,
          onReturn: reviewPanel.onReturn, onExitFocus, fallbackFocus: () => interact.current?.focus({ preventScroll: true }),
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

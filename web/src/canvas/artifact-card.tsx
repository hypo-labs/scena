import { useState, useRef, useCallback } from 'react'
import { ExternalLink, Maximize2, MessageSquarePlus, Play, Square } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import type { Role, Session } from '../access/hosted-api'
import { ReviewSurface } from '../review/review-app'
import { hosted, useReview } from '../review/use-review'
import type { Bounds, CanvasObject } from './model'
import { boardReviewHeaders, local, shared } from './share'
import './review-embed.css'

const reviewLabel = local ? 'Open artifact review (read-only)' : 'Open artifact review'
export type ArtifactStatus = { phase: 'loading' | 'ready' | 'unavailable' | 'deferred', revision?: string, displayedRevision?: string }

export function ArtifactCard({ object, bounds, capture, active, selected, boardId, boardRole, scale, session, clipped,
  commentRequest, onActivate, onFocus, onComment, onPhase, onSendReview, agentRequest, children }: {
  object: CanvasObject
  bounds: Bounds
  capture: boolean
  active: boolean
  selected: boolean
  boardId: string
  boardRole?: Role
  scale: number
  session?: Session
  clipped?: Bounds | null
  commentRequest?: string
  onActivate: () => void
  onFocus: () => void
  onComment?: () => void
  onSendReview?: (thread: string, body: string, opener?: HTMLButtonElement) => void
  agentRequest?: { thread: string, editor: React.ReactNode }
  onPhase: (id: string, status: ArtifactStatus) => void
  children?: React.ReactNode
}) {
  const [phase, setPhase] = useState<ArtifactStatus['phase']>('loading')
  const observations = useRef<((data: unknown) => void) | null>(null)
  const headers = useCallback(() => boardReviewHeaders(object.review ?? ''), [object.review])
  const authorized = !local || !!headers().Authorization
  const state = useReview(data => observations.current?.(data), session, {
    id: boardId, review: object.review ?? '', headers, shared, capture, active,
  })
  const review = state.review
  const title = review?.title || object.text || 'HTML preview'
  const allowed = hosted && session ? review?.capabilities?.comment === true : boardRole === 'editor' || boardRole === 'commenter'
  const canComment = !capture && allowed && !!review && authorized
  const canManageThreads = hosted && session ? review?.capabilities?.edit === true : authorized && boardRole === 'editor'
  const left = (clipped?.x ?? bounds.x) - bounds.x
  const top = (clipped?.y ?? bounds.y) - bounds.y
  return <article className="canvas-object canvas-artifact" data-object={object.id} data-kind="artifact" data-review={object.review} data-revision={review?.revision}
    data-selected={selected || undefined} data-active={active || undefined}
    style={{ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, visibility: clipped === null ? 'hidden' : undefined }}>
    {!capture && clipped !== null && <header className="canvas-artifact-label"
      style={clipped && { left, bottom: bounds.h - top, width: clipped.w }}>
      <span title={title}>{title}</span>
      {onComment && <button className={buttonClass} type="button" data-ui aria-label="Comment on artifact" title="Comment on artifact"
        disabled={!allowed || phase !== 'ready'} onClick={onComment}><MessageSquarePlus /></button>}
      <button className={buttonClass} type="button" data-ui aria-label={active ? 'Exit preview' : 'Interact with preview'} title={active ? 'Exit preview' : 'Interact with preview'}
        disabled={!review} aria-pressed={active} onClick={onActivate}>
        {active ? <Square /> : <Play />}
      </button>
      <button className={buttonClass} type="button" data-ui aria-label="Focus artifact" title="Focus artifact" disabled={!review} onClick={onFocus}>
        <Maximize2 />
      </button>
      {object.review && !shared && <a className={buttonClass} data-ui href={'/reviews/' + encodeURIComponent(object.review)} target="_blank"
        rel="noopener noreferrer" aria-label={reviewLabel} title={reviewLabel}><ExternalLink /></a>}
    </header>}
    <div className="canvas-artifact-clip" style={clipped ? { left, top, width: clipped.w, height: clipped.h, overflow: 'hidden' } : undefined}>
      <div className="canvas-artifact-viewport" style={clipped ? { left: -left, top: -top, width: bounds.w, height: bounds.h } : undefined}>
        <ReviewSurface state={state} onObserve={observations} embedded={{
          id: object.id, active: active && !capture, shared, session, title, canWrite: canComment, canManageThreads,
          commentRequest, scale, onSendReview, agentRequest, onPhase: next => {
            setPhase(next)
            onPhase(object.id, { phase: next, revision: review?.revision })
          },
        }} />
        {!active && phase !== 'ready' && <div className="canvas-artifact-placeholder" role="status">
          {phase === 'loading' ? 'Loading preview…' : 'Preview unavailable'}
        </div>}
        {children}
      </div>
    </div>
  </article>
}

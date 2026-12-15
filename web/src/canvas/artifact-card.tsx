import { useState, useRef, useCallback } from 'react'
import { ExternalLink, Maximize2, MessageSquarePlus, Play, Square } from 'lucide-react'
import type { Role, Session } from '../access/hosted-api'
import { ReviewSurface } from '../review/review-app'
import { hosted, useReview } from '../review/use-review'
import type { Bounds, CanvasObject } from './model'
import { boardReviewHeaders, local, shared } from './share'
import './review-embed.css'

const reviewLabel = local ? 'Open artifact review (read-only)' : 'Open artifact review'
export type ArtifactStatus = { phase: 'loading' | 'ready' | 'unavailable', revision?: string }

export function ArtifactCard({ object, bounds, capture, active, selected, boardId, boardRole, scale, session, clipPath,
  commentRequest, onActivate, onFocus, onComment, onPhase, onSendReview, children }: {
  object: CanvasObject
  bounds: Bounds
  capture: boolean
  active: boolean
  selected: boolean
  boardId: string
  boardRole?: Role
  scale: number
  session?: Session
  clipPath?: string
  commentRequest?: string
  onActivate: () => void
  onFocus: () => void
  onComment?: () => void
  onSendReview?: (thread: string, body: string) => void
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
  return <article className="canvas-object canvas-artifact" data-object={object.id} data-kind="artifact" data-review={object.review} data-revision={review?.revision}
    data-selected={selected || undefined} data-active={active || undefined}
    style={{ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, clipPath }}>
    {!capture && <header className="canvas-artifact-label">
      <span title={title}>{title}</span>
      {onComment && <button type="button" data-ui aria-label="Comment on artifact" title="Comment on artifact"
        disabled={!allowed || phase !== 'ready'} onClick={onComment}><MessageSquarePlus /></button>}
      <button type="button" data-ui aria-label={active ? 'Exit preview' : 'Interact with preview'} title={active ? 'Exit preview' : 'Interact with preview'}
        disabled={!review} aria-pressed={active} onClick={onActivate}>
        {active ? <Square /> : <Play />}
      </button>
      <button type="button" data-ui aria-label="Focus artifact" title="Focus artifact" disabled={!review} onClick={onFocus}>
        <Maximize2 />
      </button>
      {object.review && !shared && <a data-ui href={'/reviews/' + encodeURIComponent(object.review)} target="_blank"
        rel="noopener noreferrer" aria-label={reviewLabel} title={reviewLabel}><ExternalLink /></a>}
    </header>}
    <ReviewSurface state={state} onObserve={observations} embedded={{
      id: object.id, active: active && !capture, shared, session, title, canWrite: canComment, canManageThreads,
      commentRequest, scale, onSendReview, onPhase: next => {
        setPhase(next)
        onPhase(object.id, { phase: next, revision: review?.revision })
      },
    }} />
    {!active && phase !== 'ready' && <div className="canvas-artifact-placeholder" role="status">
      {phase === 'loading' ? 'Loading preview…' : 'Preview unavailable'}
    </div>}
    {children}
  </article>
}

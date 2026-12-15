import { useEffect, useState } from 'react'
import { FileCode, MessageCircle, X } from 'lucide-react'
import { isRecord } from '../preview/preview-protocol'
import type { CanvasObject } from './model'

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
  return <section className="canvas-panel canvas-picker" aria-label="Add an artifact">
    <header><h2>Add an artifact</h2><button type="button" onClick={onClose} aria-label="Close artifact picker"><X /></button></header>
    <input type="search" autoFocus aria-label="Search artifacts" placeholder="Search artifacts" value={query}
      onChange={event => setQuery(event.target.value)} />
    {error ? <p role="alert">Could not load artifacts. Reopen this panel to try again.</p> :
      !reviews ? <p role="status">Loading artifacts…</p> :
        !reviews.length ? <p>Open or publish an HTML artifact in Scena first.</p> :
          !matches?.length ? <p>No matching artifacts.</p> :
            <ul>{matches.map(review => <li key={review.review}><button type="button" onClick={() => onAttach(review)}>
              <FileCode /> <span>{review.title}</span>
            </button></li>)}</ul>}
  </section>
}

export type ThreadTarget = { x: number, y: number, anchor?: string, revision?: string, label?: string }

export function ThreadPanel({ thread, target, canComment, staleRevision, onClose, onPost, onResolve }: {
  thread?: CanvasObject
  target?: ThreadTarget
  canComment: boolean
  staleRevision: boolean
  onClose: () => void
  onPost: (text: string) => void
  onResolve: () => void
}) {
  const [draft, setDraft] = useState('')
  const title = thread ? thread.resolved ? 'Resolved thread' : 'Thread' : 'New thread'
  return <section className="canvas-panel canvas-thread" aria-label={title}>
    <header>
      <h2><MessageCircle />{title}</h2>
      {thread && canComment && <button type="button" className="canvas-small" onClick={onResolve}>
        {thread.resolved ? 'Reopen' : 'Resolve'}
      </button>}
      <button type="button" aria-label="Close thread" onClick={onClose}><X /></button>
    </header>
    {target?.label && <p className="canvas-thread-target">{target.label}</p>}
    {staleRevision && <p className="canvas-thread-target">Started on an earlier artifact revision.</p>}
    {!!thread?.messages?.length && <ol>{thread.messages.map((message, i) => <li key={i}>
      <strong>{message.name}</strong><p>{message.text}</p>
    </li>)}</ol>}
    {canComment && (thread?.messages?.length ?? 0) < 256 && <form onSubmit={event => {
      event.preventDefault()
      const text = draft.trim()
      if (!text) return
      onPost(text)
      setDraft('')
    }}>
      <textarea autoFocus={!!target} value={draft} maxLength={1000}
        placeholder={thread ? 'Write a reply' : 'Write a comment'} aria-label={thread ? 'Reply' : 'Comment'}
        onChange={event => setDraft(event.target.value)} />
      <button type="submit" className="canvas-primary" disabled={!draft.trim()}>{thread ? 'Post reply' : 'Post comment'}</button>
    </form>}
  </section>
}

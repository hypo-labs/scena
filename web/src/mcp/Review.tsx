import { ChevronLeft, ChevronRight, Eye, MessageSquare, RefreshCw, Reply, Send } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { requestId } from '../request-id'
import { commentLimit } from '../threads/draft-storage'
import { anchors, Preview } from './Preview'
import './feedback.css'
import { call, failure, isRecord, nextOffset, readHtml, rows, str, type Data } from './tools'

type ComposerProps = {
  review: string
  onSent: () => void
} & (
  | { thread: string, anchors?: never, revision?: never, html?: never }
  | { thread?: never, anchors: string[], revision: string, html: string }
)

function Composer({ review, thread, anchors, revision, html, onSent }: ComposerProps) {
  const [body, setBody] = useState('')
  const [anchor, setAnchor] = useState(anchors?.[0] ?? '')
  const index = anchors?.indexOf(anchor) ?? -1
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef<{ body: string, anchor: string, id: string }>(undefined)

  async function send() {
    if (sending || !body.trim()) return
    setSending(true)
    setError('')
    try {
      if (attempt.current?.body !== body || attempt.current.anchor !== anchor) {
        attempt.current = { body, anchor, id: requestId() }
      }
      const args = { review_id: review, body: body.trim(), attempt: attempt.current.id }
      const receipt = thread ? await call('reply', { ...args, thread_id: thread }) :
        await call('comment', { ...args, anchor, revision })
      if (receipt.review_id !== review || !str(receipt.thread_id) || (thread && receipt.thread_id !== thread)) {
        throw new Error('Scena could not confirm this message.')
      }
      attempt.current = undefined
      setBody('')
      onSent()
    } catch (err) { setError(failure(err)) }
    finally { setSending(false) }
  }

  return <div className="composer">
    {anchors && <div className="target-picker">
      <div className="preview-stage">
        <Preview html={html} targets={anchors} selected={anchor} />
      </div>
      <div className="target-controls">
        <label>Anchor
          <select value={anchor} disabled={sending} onChange={event => setAnchor(event.target.value)}>
            {anchors.map((value, i) => <option key={value} value={value}>{i + 1}. {value}</option>)}
          </select>
        </label>
        {anchors.length > 1 && <>
          <button aria-label="Previous anchor" disabled={sending || index <= 0}
            onClick={() => setAnchor(anchors[index - 1]!)}><ChevronLeft /></button>
          <small aria-live="polite">{index + 1} / {anchors.length}</small>
          <button aria-label="Next anchor" disabled={sending || index >= anchors.length - 1}
            onClick={() => setAnchor(anchors[index + 1]!)}><ChevronRight /></button>
        </>}
      </div>
    </div>}
    <textarea rows={2} value={body} disabled={sending} aria-label={thread ? 'Reply' : 'Comment'}
      placeholder={thread ? 'Write a reply…' : 'Add a comment…'} maxLength={commentLimit}
      onChange={event => setBody(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
          event.preventDefault()
          void send()
        }
      }} />
    {error && <p role="alert">{error}</p>}
    <div className="flex items-center justify-between gap-2">
      <small>Posts as your agent</small>
      <button className="primary" type="button" onClick={send} disabled={sending || !body.trim()}>
        <Send />{thread ? 'Send reply' : 'Send comment'}
      </button>
    </div>
  </div>
}

function Thread({ review, messages, writable, sent }: {
  review: string, messages: Data[], writable: boolean, sent: () => void,
}) {
  const [reply, setReply] = useState(false)
  const first = messages[0]!
  const target = isRecord(first.target) ? first.target : {}
  const label = str(target.label) || str(target.anchor) || str(target.quote)
  return <article>
    <div className="flex items-center gap-2">
      <strong className="flex-1 truncate text-sm" title={label}>{label || 'Discussion'}</strong>
      <small>{str(first.lifecycle)}</small>
    </div>
    {messages.map(message => {
      const actor = isRecord(message.actor) ? message.actor : {}
      return <div key={str(message.reply_id) || str(message.thread_id)} className="message">
        <small className="font-semibold">{str(actor.name) || str(actor.role) || 'Reviewer'}</small>
        <p>{message.deleted ? 'Message deleted' : str(message.body)}</p>
      </div>
    })}
    {writable && str(first.thread_id) && <>
      <button aria-expanded={reply} onClick={() => setReply(!reply)}><Reply />{reply ? 'Cancel' : 'Reply'}</button>
      {reply && <Composer review={review} thread={str(first.thread_id)} onSent={() => { setReply(false); sent() }} />}
    </>}
  </article>
}

export function Review({ data, thread, tools }: { data: Data, thread?: string, tools: boolean }) {
  const review_id = str(data.review_id)
  const revision = str(data.revision)
  const [feedback, setFeedback] = useState('messages' in data)
  const [discussion, setDiscussion] = useState<Data | undefined>(feedback ? data : undefined)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const [html, setHtml] = useState(str(data.preview))
  const [requested, setRequested] = useState(!feedback)
  const [previewError, setPreviewError] = useState('')
  const [retry, setRetry] = useState(0)
  const writable = tools && discussion?.can_write === true
  const names = useMemo(() => html && writable ? anchors(html) : [], [html, writable])
  const threads = new Map<string, Data[]>()
  if (discussion) {
    for (const message of rows(discussion.messages)) {
      const id = str(message.thread_id)
      const group = threads.get(id) ?? []
      group.push(message)
      threads.set(id, group)
    }
  }

  // A host can show a discussion without transferring the artifact.
  const needsSource = tools && requested
  useEffect(() => {
    if (html || !needsSource) return
    const controller = new AbortController()
    readHtml(review_id, revision, controller.signal).then(setHtml).catch(err => {
      if (!controller.signal.aborted) setPreviewError(failure(err))
    })
    return () => controller.abort()
  }, [html, needsSource, review_id, revision, retry])

  async function load(offset = 0) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const page = await call('read_feedback', { review_id, ...(thread && { thread_id: thread }), offset })
      if (page.review_id !== review_id || page.revision !== revision) {
        throw new Error('This review changed. Reopen it to read the latest feedback.')
      }
      if (offset && page.version !== discussion?.version) {
        throw new Error('The discussion changed. Refresh to read it from the start.')
      }
      const messages = rows(page.messages)
      setDiscussion({
        ...page, next_offset: nextOffset(page.next_offset, offset),
        messages: offset ? [...rows(discussion?.messages), ...messages] : messages,
      })
    } catch (err) { setError(failure(err)) }
    finally { setBusy(false) }
  }

  function onSent() {
    setSent(true)
    void load()
  }
  const next = nextOffset(discussion?.next_offset)
  const retryPreview = <div className="notice">
    <p role="alert">{previewError}</p>
    <button onClick={() => { setPreviewError(''); setRetry(n => n + 1) }}>Retry preview</button>
  </div>
  return <>
    {tools && <nav className="review-nav" aria-label="Review">
      <button aria-pressed={!feedback} onClick={() => { setFeedback(false); setRequested(true) }}><Eye />Preview</button>
      <button aria-pressed={feedback} onClick={() => {
        setFeedback(true)
        if (!discussion) void load()
      }}><MessageSquare />Feedback</button>
      {feedback ? <button className="icon ml-auto" disabled={busy} aria-label="Refresh feedback"
        onClick={() => { setSent(false); void load() }}><RefreshCw /></button> :
        <small className="ml-auto">Static preview</small>}
    </nav>}
    <div className="preview-stage" hidden={feedback}>
      {html ? <Preview html={html} /> : previewError ? retryPreview :
        <p className="notice" role="status">{tools ? 'Loading preview…' : 'Open Scena to view this review.'}</p>}
    </div>
    <section className="discussion feedback-panel" aria-label="Feedback" hidden={!feedback}>
      {sent && <p role="status">Message sent.</p>}
      {error && <p role="alert">{error}</p>}
      {discussion && !threads.size && !names.length && <p className="notice">No feedback yet.</p>}
      {writable && !thread && (names.length ? <Composer review={review_id} revision={revision} html={html} anchors={names} onSent={onSent} /> :
        previewError ? retryPreview : html ? <p className="notice">No anchors. Open Scena to select a target.</p> :
          <button className="mt-2" disabled={requested} onClick={() => setRequested(true)}>
            {requested ? 'Loading anchors…' : 'New comment'}
          </button>)}
      {Array.from(threads, ([id, messages]) => <Thread key={id} review={review_id} messages={messages}
        writable={writable} sent={onSent} />)}
      {tools && next !== null && <button className="mx-auto my-2" disabled={busy} onClick={() => load(next)}>Load more</button>}
      {busy && <p role="status" className="notice">Loading feedback…</p>}
    </section>
  </>
}

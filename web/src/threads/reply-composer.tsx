import { markdownHint } from './message-markdown'
import { useId, useRef, useState } from 'react'
import { requestId } from '../request-id'
import { validReply } from '../review/use-review'
import type { ReviewWriter, WriteProgress } from '../review/use-review'
import { ReviewButton } from '../ui/review-controls'
import { isRecord } from '../preview/preview-protocol'
import { composerActions, composerField } from './comment-composer'
import { commentLimit, unconfirmedWrite, useDraft } from './draft-storage'

type Attempt = { attempt: string, body: string, name?: string }
type ReplyDraft = { body: string, attempt?: Attempt }
const emptyDraft: ReplyDraft = { body: '' }

function parseDrafts(value: unknown): Record<string, ReplyDraft> {
  if (!isRecord(value)) return {}
  const drafts: [string, ReplyDraft][] = []
  for (const [thread, draft] of Object.entries(value)) {
    if (!isRecord(draft) || typeof draft.body !== 'string') continue
    const attempt = draft.attempt
    const pending = isRecord(attempt) && typeof attempt.attempt === 'string' && typeof attempt.body === 'string'
      ? { attempt: attempt.attempt, body: attempt.body, name: typeof attempt.name === 'string' ? attempt.name : undefined }
      : undefined
    drafts.push([thread, { body: draft.body, attempt: pending }])
  }
  return Object.fromEntries(drafts)
}

export function useReplyComposer({ refresh, reportUnavailable, canWrite, write, onWrite, persist, name, scope }: {
  refresh: () => Promise<unknown>, reportUnavailable: () => void, canWrite: boolean,
  write: ReviewWriter, onWrite?: WriteProgress, persist: boolean, name?: string, scope: string,
}) {
  const [drafts, update] = useDraft(scope + '/replies', parseDrafts, {}, persist)
  const [notices, setNotices] = useState<Record<string, string>>({})
  const [posting, setPosting] = useState<ReadonlySet<string>>(new Set())
  const inFlight = useRef(new Set<string>())

  function setNotice(thread: string, message: string) {
    setNotices(previous => ({ ...previous, [thread]: message }))
  }

  function setBody(thread: string, body: string) {
    update(previous => ({ ...previous, [thread]: { ...previous[thread], body } }))
  }

  async function submit(thread: string) {
    const draft = drafts[thread] ?? emptyDraft
    if (!canWrite || !draft.body.trim() || Array.from(draft.body).length > commentLimit ||
        inFlight.current.has(thread)) return

    const retry = draft.attempt?.body === draft.body ? draft.attempt : undefined
    const attempt = retry ?? { attempt: requestId(), body: draft.body, name }
    update(previous => ({ ...previous, [thread]: { ...draft, attempt } }))
    inFlight.current.add(thread)
    setPosting(new Set(inFlight.current))
    setNotice(thread, '')
    let saved = false
    onWrite?.('pending')
    try {
      const response = await write('/threads/' + encodeURIComponent(thread) + '/replies', attempt)
      if (!response.ok) {
        if (unconfirmedWrite(response.status, !!retry)) throw Error()
        update(previous => {
          const current = previous[thread]
          return current?.attempt?.attempt === attempt.attempt
            ? { ...previous, [thread]: { body: current.body } } : previous
        })
        setNotice(thread, 'Could not post the reply.')
        return
      }
      const reply: unknown = await response.json()
      if (!validReply(reply) || reply.body !== attempt.body) throw Error()
      saved = true
      update(previous => {
        const current = previous[thread]
        return current?.attempt?.attempt === attempt.attempt
          ? { ...previous, [thread]: { body: current.body === attempt.body ? '' : current.body } } : previous
      })
      await refresh().catch(reportUnavailable)
      setNotice(thread, 'Reply posted.')
    } catch {
      setNotice(thread, 'Reply unconfirmed. Retry to check whether it was posted.')
    } finally {
      onWrite?.(saved ? 'saved' : 'failed')
      inFlight.current.delete(thread)
      setPosting(new Set(inFlight.current))
    }
  }

  return { drafts, notices, posting, setBody, submit }
}

export function ReplyComposer({ thread, composer }:
  { thread: string, composer: ReturnType<typeof useReplyComposer> }) {
  const fieldId = useId()
  const limitId = fieldId + '-limit'
  const hintId = fieldId + '-markdown'
  const draft = composer.drafts[thread] ?? emptyDraft
  const excess = Array.from(draft.body).length - commentLimit
  const pending = composer.posting.has(thread)
  const message = composer.notices[thread]
  const retry = !pending && draft.attempt?.body === draft.body
  const error = message && message !== 'Reply posted.'
  return <form className="shrink-0 space-y-2 border-0 border-t border-solid border-border px-[var(--drawer-gutter)] pt-3 pb-4"
    onSubmit={event => { event.preventDefault(); void composer.submit(thread) }}>
    <div aria-live="polite" role="status" className={error ? 'text-xs text-danger' : 'sr-only'}>{message}</div>
    <label htmlFor={fieldId} className="block text-sm font-semibold">Reply</label>
    <textarea id={fieldId} className={composerField + ' h-[68px] min-h-[68px] max-h-[130px] resize-y phone:min-h-[98px] phone:max-h-none phone:resize-none'}
      aria-invalid={excess > 0} aria-describedby={excess > 0 ? `${hintId} ${limitId}` : hintId}
      placeholder="Add a reply…" value={draft.body} rows={2}
      onChange={event => composer.setBody(thread, event.target.value)} />
    <small id={hintId} className="block text-xs text-muted">{markdownHint}</small>
    {excess > 0 && <small id={limitId} className="block text-xs text-danger">
      Remove {excess} {excess === 1 ? 'character' : 'characters'} to post.
    </small>}
    <div className={composerActions}>
      <ReviewButton className="px-4 text-sm"
        type="submit" primary
        disabled={pending || excess > 0 || !draft.body.trim()}>
        {pending ? 'Posting reply…' : retry ? 'Retry reply' : 'Post reply'}
      </ReviewButton>
    </div>
  </form>
}

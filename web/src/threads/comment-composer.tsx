import { markdownHint } from './message-markdown'
import { useId, useRef, useState } from 'react'
import { requestId } from '../request-id'
import { isRecord, validTarget } from '../preview/preview-protocol'
import type { Target } from '../preview/preview-protocol'
import { Icon, ReviewButton } from '../ui/review-controls'
import type { ReviewWriter, WriteProgress } from '../review/use-review'
import { commentLimit, unconfirmedWrite, useDraft } from './draft-storage'

export type Pick = { revision: string, target: Target }
type Attempt = Pick & { attempt: string, body: string, name?: string, send_to_agent?: boolean }
type Draft = { body: string, sendToAgent: boolean, attempt?: Attempt }
const emptyDraft: Draft = { body: '', sendToAgent: false }
export const pickPrompt = 'Pick a target in the current preview.'
export const composerField = 'review-field block w-full rounded-control ' +
  'px-2.5 py-2 text-base text-ink placeholder:text-muted'
export const composerActions = 'flex flex-wrap items-center justify-end gap-1 phone:[&>button:last-child]:w-full'

export function targetName(target: Target) {
  if ('anchor' in target) return target.label || target.anchor
  if (target.kind === 'range') return target.label || target.quote
  return target.label || target.tag
}

const targetTypes: Record<string, string> = {
  img: 'Image', svg: 'Image', figure: 'Figure', canvas: 'Canvas', video: 'Video', audio: 'Audio',
  button: 'Button', input: 'Input', select: 'Select', textarea: 'Text field', a: 'Link',
}

export function threadTitle(target: Target) {
  const type = 'tag' in target && Object.hasOwn(targetTypes, target.tag) ? targetTypes[target.tag] ?? 'Element' : 'Element'
  const words = (target.quote.trim() || target.label.trim() || type).split(/\s+/)
  const prefix = Array.from(words.slice(0, 8).join(' '))
  const title = prefix.slice(0, 72).join('').trimEnd()
  return words.length > 8 || prefix.length > 72 ? title + '...' : title
}

function parseDraft(value: unknown): Draft {
  if (!isRecord(value) || typeof value.body !== 'string') return emptyDraft
  const attempt = value.attempt
  if (isRecord(attempt) && validTarget(attempt.target) && typeof attempt.revision === 'string' &&
      typeof attempt.attempt === 'string' && attempt.body === value.body) {
    return { body: value.body, sendToAgent: value.sendToAgent === true || attempt.send_to_agent === true, attempt: {
      target: attempt.target, revision: attempt.revision, attempt: attempt.attempt, body: value.body,
      name: typeof attempt.name === 'string' ? attempt.name : undefined,
      send_to_agent: typeof attempt.send_to_agent === 'boolean' ? attempt.send_to_agent : undefined,
    } }
  }
  return { body: value.body, sendToAgent: value.sendToAgent === true }
}

type ComposerOptions = {
  name?: string
  pick: Pick | null
  clearPick: () => void
  onPosted: (sentToAgent: boolean) => void
  refresh: () => Promise<unknown>
  reportUnavailable: () => void
  write: ReviewWriter
  onWrite?: WriteProgress
  persist: boolean
  scope: string
  canSendToAgent: boolean
  onHandoffPosted?: (thread: string) => void
  onHandoff?: (thread: string) => void
}

export function useCommentComposer({ name, pick, clearPick, onPosted, refresh, reportUnavailable, write, onWrite, persist,
  scope, onHandoffPosted, onHandoff, canSendToAgent }: ComposerOptions) {
  const [{ body, sendToAgent, attempt }, update] = useDraft(scope + '/comment', parseDraft, emptyDraft, persist)
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState(false)
  const posting = useRef(false)
  const excess = Array.from(body).length - commentLimit
  const canSubmit = !pending && (!!attempt || (!!pick && !!body.trim() && excess <= 0))

  async function submit() {
    if (!canSubmit || posting.current) return
    const payload = attempt ?? (pick && {
      attempt: requestId(), body, revision: pick.revision, name, send_to_agent: canSendToAgent && sendToAgent && !onHandoff,
      target: pick.target,
    })
    if (!payload) return
    posting.current = true
    setPending(true)
    setNotice('')
    update(() => ({ body, sendToAgent, attempt: payload }))
    let saved = false
    onWrite?.('pending')
    try {
      const response = await write('/threads', payload)
      if (response.status === 409) {
        update(() => ({ body, sendToAgent }))
        clearPick()
        setNotice(pickPrompt)
        await refresh().catch(reportUnavailable)
      } else if (!response.ok) {
        if (unconfirmedWrite(response.status, !!attempt)) throw Error()
        setNotice('Could not save the comment.')
        update(() => ({ body, sendToAgent }))
      } else {
        const receipt: unknown = await response.json()
        if (!isRecord(receipt) || typeof receipt.thread !== 'string') throw Error('Invalid comment receipt')
        saved = true
        // The refresh can outlive this page. Record the thread before clearing its draft.
        if (sendToAgent && onHandoff) onHandoffPosted?.(receipt.thread)
        update(() => emptyDraft)
        clearPick()
        await refresh().catch(reportUnavailable)
        onPosted(payload.send_to_agent === true)
        if (sendToAgent && onHandoff) onHandoff(receipt.thread)
      }
    } catch {
      setNotice('Submission unconfirmed. Retry this comment.')
    } finally {
      onWrite?.(saved ? 'saved' : 'failed')
      posting.current = false
      setPending(false)
    }
  }

  return {
    attempt, body, canSubmit, excess, notice, pending, sendToAgent, canSendToAgent, handoff: !!onHandoff, readOnly: !!attempt || pending,
    setBody: (body: string) => update(draft => ({ ...draft, body })),
    setSendToAgent: (sendToAgent: boolean) => update(draft => ({ ...draft, sendToAgent })),
    resetTarget: () => setNotice(''),
    submit, target: attempt?.target ?? pick?.target,
  }
}

type CommentComposerProps = {
  composer: ReturnType<typeof useCommentComposer>
  scrollClass: string
  onPick: () => void
}

export function CommentComposer({ composer, scrollClass, onPick }: CommentComposerProps) {
  const { target, body, readOnly, excess, attempt, canSubmit, notice, pending,
    sendToAgent, canSendToAgent, handoff, setBody, setSendToAgent, submit } = composer
  const fieldId = useId()
  const limitId = fieldId + '-limit'
  const hintId = fieldId + '-markdown'
  const helpId = fieldId + '-help'
  const isQuote = target && 'kind' in target && target.kind === 'range'
  return <>
    <div className={scrollClass + ' phone:max-h-32 phone:flex-none'}>
      {target ?
        <div className="review-attachment flex items-start gap-2.5 rounded-control border px-3 py-2.5 text-sm">
          <span className="mt-0.5 text-muted"><Icon name={isQuote ? 'quote' : 'file'} /></span>
          <span className="min-w-0">
            <span className="mb-0.5 block text-xs font-semibold text-muted">{isQuote ? 'Selected text' : 'Selected element'}</span>
            <span className="whitespace-pre-wrap">{target.quote || targetName(target)}</span>
          </span>
          {!readOnly && <ReviewButton aria-label="Change target" className="ml-auto shrink-0" onClick={onPick}>Change</ReviewButton>}
        </div>
        : <ReviewButton onClick={onPick}>Pick a target</ReviewButton>}

    </div>
    <form className="grid gap-2 border-0 border-t border-solid border-border px-[var(--drawer-gutter)] pt-3 pb-4 phone:flex phone:flex-1 phone:flex-col"
      onSubmit={event => { event.preventDefault(); void submit() }}>
      {notice && <p role="alert" className="my-1 text-xs">{notice}</p>}
      <label htmlFor={fieldId} className="text-sm font-semibold">Comment</label>
      <textarea data-tour="comment" id={fieldId} aria-describedby={excess > 0 ? `${hintId} ${limitId}` : hintId} aria-invalid={excess > 0}
        className={composerField + ' h-[68px] min-h-[68px] max-h-[130px] resize-y phone:min-h-[98px] phone:max-h-none phone:flex-1 phone:resize-none'}
        value={body} readOnly={readOnly} rows={2}
        placeholder="What should change?" onChange={event => setBody(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
            event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
          event.preventDefault()
          if (!event.repeat && canSubmit) event.currentTarget.form?.requestSubmit()
        }} />
      <small id={hintId} className="block text-xs text-muted">{markdownHint}</small>
      {excess > 0 && <small id={limitId} className="block text-xs text-danger">
        Remove {excess} {excess === 1 ? 'character' : 'characters'} to post.
      </small>}
      <div data-tour="delivery" className={composerActions + ' gap-x-3'}>
        {canSendToAgent && <label className="me-auto flex min-h-8 touch:min-h-11 shrink-0 cursor-pointer items-center gap-2 rounded-control px-1.5 text-sm whitespace-nowrap hover:bg-active has-disabled:cursor-default has-disabled:text-muted phone:basis-full">
          <input type="checkbox" className="m-0 size-4 accent-action focus-visible:outline-offset-2"
            checked={sendToAgent} disabled={readOnly}
            aria-describedby={sendToAgent ? helpId : undefined}
            onChange={event => setSendToAgent(event.target.checked)} />
          <Icon name="send" /><span>Send to agent</span>
        </label>}
        <ReviewButton type="submit" primary className="shrink-0 px-3 text-sm whitespace-nowrap" disabled={!canSubmit}>
          {pending ? 'Posting comment…' : attempt ? 'Retry comment' :
            canSendToAgent && sendToAgent ? 'Post and send' : 'Post comment'}
        </ReviewButton>
      </div>
      {canSendToAgent && sendToAgent && <p id={helpId} className="m-0 px-1.5 text-xs text-muted">
        {handoff ? 'Sends the posted conversation to the board queue.' : 'Queues even when no agent is watching.'}
      </p>}
    </form>
  </>
}

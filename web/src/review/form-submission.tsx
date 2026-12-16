import { Dialog } from '@base-ui/react/dialog'
import { useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { isRecord } from '../preview/preview-protocol'
import type { SubmissionProposal, SubmissionResult } from '../preview/preview-protocol'
import { requestId } from '../request-id'
import { ReviewButton } from '../ui/review-controls'
import type { ReviewWriter, Snapshot } from './use-review'

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const identifier = /^[a-zA-Z0-9_.-]{1,64}$/
const encoder = new TextEncoder()
function scalar(value: unknown) {
  return typeof value === 'boolean' ||
    (typeof value === 'number' && Math.abs(value) <= Number.MAX_SAFE_INTEGER) ||
    (typeof value === 'string' && !/[\0\uD800-\uDFFF]/u.test(value) && encoder.encode(value).length <= 8192)
}

// Match store/submissions.rs. Only this parsed copy reaches the dialog and writer.
function prepare(form: unknown, revision: string, attempt = requestId()) {
  if (!isRecord(form) || Object.keys(form).length !== 2 ||
      typeof form.formId !== 'string' || !identifier.test(form.formId) || !isRecord(form.values)) return
  const entries = Object.entries(form.values)
  if (!entries.length || entries.length > 64 || !entries.every(([name, value]) =>
    identifier.test(name) && (Array.isArray(value) ? value.length <= 64 && value.every(scalar) : scalar(value)))) return
  const input = { schema_version: 1, attempt, revision, form_id: form.formId, values: form.values }
  if (encoder.encode(JSON.stringify(input)).length <= 32768) return input
}

type Attempt = {
  input: NonNullable<ReturnType<typeof prepare>>
  review: string
  respond?: SubmissionProposal['respond']
  finalFocus?: SubmissionProposal['finalFocus']
  phase: 'confirm' | 'sending' | 'retry'
  error?: string
}

// Scope uncertain deliveries to this tab and review, like comment drafts.
// Never restore a preview callback or retry automatically.
const pendingKey = 'scena/drafts/' + location.pathname + '/submission'
function recover() {
  try {
    const raw = sessionStorage.getItem(pendingKey)
    if (!raw || raw.length > 32768) return
    const saved: unknown = JSON.parse(raw)
    if (!isRecord(saved) || saved.schema_version !== 1 || typeof saved.attempt !== 'string' ||
        !uuid.test(saved.attempt) || typeof saved.revision !== 'string' || !/^[a-f0-9]{64}$/.test(saved.revision)) return
    const input = prepare({ formId: saved.form_id, values: saved.values }, saved.revision, saved.attempt)
    if (JSON.stringify(input) === raw) return input
  } catch {}
}

export function useFormSubmission(review: Snapshot | undefined, available: boolean, write: ReviewWriter,
                                  notice: (text: string) => void) {
  const [attempt, setAttempt] = useState<Attempt>()
  // Message and click handlers must agree before the next render.
  const current = useRef<Attempt>(undefined)
  function update(next?: Attempt) {
    current.current = next
    setAttempt(next)
  }
  function finish(active: Attempt, result: SubmissionResult) {
    if (current.current !== active) return
    update()
    if (active.phase !== 'confirm') {
      try { sessionStorage.removeItem(pendingKey) } catch {}
    }
    active.respond?.(result)
  }
  function reset() {
    const active = current.current
    if (active?.phase === 'confirm') finish(active, { status: 'unavailable' })
  }
  useLayoutEffect(() => {
    if (!available || review?.source_status !== 'available') reset()
  }, [available, review?.source_status])

  const id = review?.review
  useLayoutEffect(() => {
    if (!id || !available || current.current) return
    const input = recover()
    if (input) update({ review: id, input, phase: 'retry' })
  }, [id, available])

  function propose({ form, respond, finalFocus }: SubmissionProposal) {
    if (current.current) return respond({ status: 'busy' })
    if (!review || !available || review.source_status !== 'available') return respond({ status: 'unavailable' })
    const input = prepare(form, review.revision)
    if (!input) return respond({ status: 'invalid' })
    update({ input, review: review.review, respond, finalFocus, phase: 'confirm' })
  }

  async function confirm(active: Attempt) {
    if (active !== current.current || active.phase === 'sending') return
    if (!review || review.review !== active.review || !review.localSubmissions ||
        (active.phase === 'confirm' && (!available || review.source_status !== 'available' ||
          active.input.revision !== review.revision))) return reset()
    // Without a durable attempt a lost receipt and reload can cause a second write.
    try {
      sessionStorage.setItem(pendingKey, JSON.stringify(active.input))
    } catch {
      return update({ ...active, error: 'Scena could not save the pending response in this tab. Free browser storage and try again. This request was not sent.' })
    }
    const sending: Attempt = { ...active, phase: 'sending', error: undefined }
    update(sending)
    try {
      const response = await write('/submissions', active.input)
      if ([400, 401, 403, 409, 413, 429].includes(response.status)) {
        const error = response.status === 409 ? 'Review changed. Check the latest preview before submitting.' :
          response.status === 429 ? 'Local queue full. Finish a response before submitting.' :
          response.status === 401 || response.status === 403 ? 'Restore author access to this local review.' :
          'Scena rejected the response. Check your local review and form values.'
        // A rejected retry says nothing about whether the first request committed.
        if (active.phase === 'retry') return update({ ...active, error })
        notice(error)
        return finish(sending, { status: 'unavailable' })
      }
      if (!response.ok) throw Error()
      const receipt: unknown = await response.json()
      const prefix = active.review + '/'
      if (!isRecord(receipt) || receipt.schema_version !== 1 || typeof receipt.submission !== 'string' ||
          !receipt.submission.startsWith(prefix) || !uuid.test(receipt.submission.slice(prefix.length))) throw Error()
      notice('Queued for your local agent. ' + receipt.submission)
      finish(sending, { status: 'queued', submissionId: receipt.submission.slice(prefix.length) })
    } catch {
      // The owner may have committed before the connection failed. Keep the
      // approved bytes and attempt even if the iframe has since reloaded.
      update({ ...sending, phase: 'retry' })
    }
  }
  function dismiss(active: Attempt) {
    if (active.phase !== 'sending') finish(active, { status: active.phase === 'retry' ? 'unknown' : 'cancelled' })
  }
  return { attempt, propose, reset, confirm, dismiss }
}

export function FormSubmissionDialog({ submission, container }: {
  submission: ReturnType<typeof useFormSubmission>
  container: RefObject<HTMLDivElement | null>
}) {
  const { attempt, confirm, dismiss } = submission
  const popup = useRef<HTMLDivElement>(null)
  if (!attempt) return null
  const sending = attempt.phase === 'sending'
  const retry = attempt.phase === 'retry'
  // Display formatting controls as escapes so they cannot reorder fields.
  const values = JSON.stringify(attempt.input.values, null, 2).replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu,
    char => char.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join(''))
  return <Dialog.Root open onOpenChange={next => { if (!next && !retry) dismiss(attempt) }}>
    <Dialog.Portal container={container} className="contents">
      <Dialog.Backdrop data-ui className="identity-backdrop fixed inset-0 z-30" />
      <Dialog.Viewport data-ui className="absolute inset-0 z-30 grid place-items-center overflow-auto p-4">
        <Dialog.Popup ref={popup} finalFocus={() => {
          if (document.activeElement !== document.body && !popup.current?.contains(document.activeElement)) return false
          return attempt.finalFocus?.() ?? false
        }}
          className="identity-popup w-full min-w-0 max-w-lg rounded-surface border border-solid border-border bg-panel p-4 text-sm shadow-lift outline-none [overflow-wrap:anywhere]">
          <Dialog.Title className="review-heading m-0">Queue response for your local agent?</Dialog.Title>
          <Dialog.Description className="my-2 text-muted">
            Scena will save these values in the local queue for review {attempt.review}.
          </Dialog.Description>
          <strong>Form · {attempt.input.form_id}</strong>
          <pre dir="ltr" tabIndex={0} className="my-2 max-h-[40dvh] overflow-auto rounded-control bg-field p-3 text-xs whitespace-pre-wrap">{values}</pre>
          {(retry || attempt.error) && <p role="alert">
            {attempt.error}
            {retry && <> Scena could not confirm delivery for revision <code>{attempt.input.revision.slice(0, 12)}</code>.
              {' '}Retry the same response or check the queue before submitting again.</>}
          </p>}
          <div className="mt-3 flex justify-end gap-2">
            <ReviewButton disabled={sending} onClick={() => dismiss(attempt)}>{retry ? 'Discard retry' : 'Cancel'}</ReviewButton>
            <ReviewButton primary focusableWhenDisabled disabled={sending} onClick={() => void confirm(attempt)}>
              {sending ? 'Sending…' : retry ? 'Retry response' : 'Queue response'}
            </ReviewButton>
          </div>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}

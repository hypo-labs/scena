import { instanceName } from '../instance'
import { Dialog } from '@base-ui/react/dialog'
import { useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { isRecord } from '../preview/preview-protocol'
import type { SubmissionProposal, SubmissionResult } from '../preview/preview-protocol'
import { requestId } from '../request-id'
import { BrandLockup } from '../ui/review-theme'
import { Button } from '../ui/controls'
import { clearSubmissionPending, hosted, legacyLocalRetry, submissionPendingKey } from './use-review'
import type { SubmissionWriter, Snapshot } from './use-review'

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
  if (!isRecord(form) || Object.keys(form).some(key => !['formId', 'values', 'labels'].includes(key)) ||
      typeof form.formId !== 'string' || !identifier.test(form.formId) || !isRecord(form.values)) return
  const entries = Object.entries(form.values)
  if (!entries.length || entries.length > 64 || !entries.every(([name, value]) =>
    identifier.test(name) && (Array.isArray(value) ? value.length <= 64 && value.every(scalar) : scalar(value)))) return
  const input = { schema_version: 1, attempt, revision, form_id: form.formId, values: form.values }
  if (encoder.encode(JSON.stringify(input)).length <= 32768) return input
}

function readLabels(labels: unknown, values: Record<string, unknown>) {
  if (!isRecord(labels)) return {}
  return Object.fromEntries(Object.entries(labels).filter(([name, label]) =>
    Object.hasOwn(values, name) && typeof label === 'string' && label.trim() &&
    label.length <= 120 && !/[\p{C}\p{Zl}\p{Zp}]/u.test(label)))
}

type Attempt = {
  input: NonNullable<ReturnType<typeof prepare>>
  review: string
  scope: string
  respond?: SubmissionProposal['respond']
  finalFocus?: SubmissionProposal['finalFocus']
  labels: Record<string, unknown>
  phase: 'confirm' | 'sending' | 'retry' | 'paused' | 'saved' | 'changed'
  error?: string
}

// Restore only attempts approved for this tab, review and permission.
function recover(scope: string) {
  try {
    const raw = sessionStorage.getItem(submissionPendingKey)
    if (!raw || raw.length > 65536) return
    const record: unknown = JSON.parse(raw)
    if (!isRecord(record) || (record.scope !== scope && !(legacyLocalRetry && record.scope === undefined))) {
      clearSubmissionPending()
      return
    }
    const saved = 'input' in record ? record.input : record
    if (!isRecord(saved) || saved.schema_version !== 1 || typeof saved.attempt !== 'string' ||
        !uuid.test(saved.attempt) || typeof saved.revision !== 'string' || !/^[a-f0-9]{64}$/.test(saved.revision)) return
    const input = prepare({ formId: saved.form_id, values: saved.values }, saved.revision, saved.attempt)
    if (input && JSON.stringify(input) === JSON.stringify(saved)) {
      return { input, labels: readLabels(record.labels, input.values) }
    }
  } catch {}
}

export function useFormSubmission(
  review: Snapshot | undefined, scope: string | undefined, available: boolean, write: SubmissionWriter,
) {
  const [attempt, setAttempt] = useState<Attempt>()
  // Message and click handlers must agree before the next render.
  const current = useRef<Attempt>(undefined)
  function update(next?: Attempt) {
    current.current = next
    setAttempt(next)
  }
  function changed(active: Attempt) {
    active.respond?.({ status: 'unavailable' })
    update({ ...active, phase: 'changed', respond: undefined, error: undefined })
  }
  function finish(active: Attempt, result: SubmissionResult) {
    if (current.current !== active) return
    update()
    if (active.phase === 'retry') clearSubmissionPending()
    active.respond?.(result)
  }
  function reset() {
    const active = current.current
    if (active?.phase !== 'confirm') return
    if (review && active.input.revision !== review.revision) changed(active)
    else finish(active, { status: 'unavailable' })
  }
  const id = review?.review
  useLayoutEffect(() => {
    const active = current.current
    if (active && (active.scope !== scope || active.review !== id)) {
      clearSubmissionPending()
      const uncertain = active.phase === 'retry' || active.phase === 'paused' || active.phase === 'sending'
      active.respond?.({ status: uncertain ? 'unknown' : 'unavailable' })
      update()
    }
    if (!id || !scope || !available || current.current) return
    const pending = recover(scope)
    if (pending) update({ ...pending, review: id, scope, phase: 'retry' })
  }, [id, scope, available])

  useLayoutEffect(() => {
    const active = current.current
    if (active?.phase === 'confirm' && review && active.input.revision !== review.revision) changed(active)
    else if (!available || review?.source_status !== 'available') reset()
  }, [available, review?.source_status, review?.revision])

  function propose({ form, respond, finalFocus }: SubmissionProposal) {
    if (current.current) return respond({ status: 'busy' })
    if (!review || !scope || !available || review.source_status !== 'available') return respond({ status: 'unavailable' })
    const input = prepare(form, review.revision)
    if (!input || !isRecord(form)) return respond({ status: 'invalid' })
    update({ input, labels: readLabels(form.labels, input.values), review: review.review, scope, respond, finalFocus, phase: 'confirm' })
  }

  async function confirm(active: Attempt) {
    if (active !== current.current || (active.phase !== 'confirm' && active.phase !== 'retry')) return
    if (!review || review.review !== active.review || scope !== active.scope ||
        (active.phase === 'confirm' && (!available || review.source_status !== 'available' ||
          active.input.revision !== review.revision))) return reset()
    // Without a durable attempt a lost receipt and reload can cause a second write.
    try {
      sessionStorage.setItem(submissionPendingKey, JSON.stringify({ scope, input: active.input, labels: active.labels }))
    } catch {
      return update({ ...active, error: `${instanceName} could not save the pending response in this tab. Free browser storage and try again. This request was not sent.` })
    }
    const sending: Attempt = { ...active, phase: 'sending', error: undefined }
    update(sending)
    try {
      const response = await write(active.scope, active.input)
      if (current.current !== sending) return
      if ([400, 401, 403, 404, 409, 413, 429].includes(response.status)) {
        const error = response.status === 409 ? 'Review changed. Check the latest preview before submitting.' :
          response.status === 429 ? 'The submission queue is full. Try again after a response is processed.' :
          [401, 403, 404].includes(response.status) ? hosted || !location.hostname.startsWith('127.')
            ? 'Restore submission access to this review.' : 'Restore author access to this local review.' :
          `${instanceName} rejected the response. Check the review and form values.`
        // A rejected retry says nothing about whether the first request committed.
        if (active.phase === 'retry') return update({ ...active, error })
        clearSubmissionPending()
        if (response.status === 409) return changed(sending)
        return update({ ...active, error })
      }
      if (!response.ok) throw Error()
      const receipt: unknown = await response.json()
      if (current.current !== sending) return
      const prefix = active.review + '/'
      if (!isRecord(receipt) || receipt.schema_version !== 1 || typeof receipt.submission !== 'string' ||
          !receipt.submission.startsWith(prefix) || !uuid.test(receipt.submission.slice(prefix.length))) throw Error()
      clearSubmissionPending()
      sending.respond?.({ status: 'queued', submissionId: receipt.submission.slice(prefix.length) })
      update({ ...sending, phase: 'saved', respond: undefined })
    } catch {
      // The owner may have committed before the connection failed. Keep the
      // approved bytes and attempt even if the iframe has since reloaded.
      if (current.current === sending) update({ ...sending, phase: 'retry' })
    }
  }
  function dismiss(active: Attempt) {
    if (active.phase !== 'sending') finish(active, { status: active.phase === 'retry' ? 'unknown' : 'cancelled' })
  }
  function close(active: Attempt) {
    if (current.current !== active) return
    if (active.phase === 'retry') update({ ...active, phase: 'paused' })
    else dismiss(active)
  }
  function resume() {
    const active = current.current
    if (active?.phase === 'paused') update({ ...active, phase: 'retry' })
  }
  return { attempt, open: !!attempt && attempt.phase !== 'paused', propose, reset, confirm, dismiss, close, resume }
}

function readableLabel(name: string) {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.-]+/g, ' ').trim()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name
}

function scalarValue(value: unknown) {
  if (typeof value === 'boolean') return <em>{value ? 'True' : 'False'}</em>
  if (typeof value === 'number') return <span className="tabular-nums">{value}</span>
  const text = String(value)
  if (!text) return <em>Blank</em>
  const controls = text.trim()
    ? /([\p{Cf}\p{Zl}\p{Zp}\u0000-\u0008\u000b-\u001f\u007f-\u009f]+)/gu
    : /(.+)/gsu
  return <bdi dir="auto" className="whitespace-pre-wrap">{text.split(controls).map((part, index) =>
    index % 2 ? <mark key={index} className="rounded-control bg-field px-1 font-mono text-xs text-muted">
      {Array.from(part, char => 'U+' + char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')).join(' ')}
    </mark> : part)}</bdi>
}

export function FormSubmissionDialog({ submission, container, frame, phone }: {
  submission: ReturnType<typeof useFormSubmission>
  container: RefObject<HTMLDivElement | null>
  frame: RefObject<HTMLIFrameElement | null>
  phone: boolean
}) {
  const { attempt, confirm, dismiss, close, resume } = submission
  const popup = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const done = useRef<HTMLButtonElement>(null)
  const resumeButton = useRef<HTMLButtonElement>(null)
  const phase = attempt?.phase
  const desktopConfirm = !phone && phase === 'confirm'
  useLayoutEffect(() => {
    const confirming = attempt
    if (!confirming || !desktopConfirm) return
    // A click into the cross-origin preview blurs this window without bubbling.
    let checkFocus: number | undefined
    const onBlur = () => {
      checkFocus = window.setTimeout(() => {
        if (document.activeElement === frame.current) close(confirming)
      })
    }
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('blur', onBlur)
      clearTimeout(checkFocus)
    }
  }, [attempt, close, desktopConfirm, frame])
  useLayoutEffect(() => {
    if (phase === 'saved' || phase === 'changed') done.current?.focus()
    if (phase === 'paused') resumeButton.current?.focus()
  }, [phase])
  if (!attempt) return null
  if (phase === 'paused') return <Button size="form" data-ui data-review-occluder ref={resumeButton} onClick={resume}
    className="form-submission-resume absolute z-[5] border border-solid border-border bg-panel px-3 text-sm shadow-lift">
    Resume response
  </Button>
  const sending = phase === 'sending'
  const retry = phase === 'retry'
  const saved = phase === 'saved'
  const changed = phase === 'changed'
  const complete = saved || changed
  const title = saved ? 'Response saved' : changed ? 'Review updated' :
    retry ? 'Response unconfirmed' : 'Review your response'
  const description = saved ? 'An agent can pick this up from the submission queue.' :
    changed ? `${instanceName} did not save this response. Check the latest preview before sending again.` :
    retry ? `${instanceName} could not confirm delivery. You can retry without creating a duplicate.` :
    <>{instanceName} will save these answers to the review queue at <bdi>{location.host}</bdi>.</>
  return <Dialog.Root open modal={!desktopConfirm} disablePointerDismissal={!desktopConfirm}
    onOpenChange={next => { if (!next) close(attempt) }}>
    <Dialog.Portal container={container} className="contents">
      <Dialog.Backdrop data-ui className="absolute inset-0 z-30 hidden bg-[var(--margin-scrim)] phone:block" />
      <Dialog.Popup data-ui ref={popup} initialFocus={heading} finalFocus={() => {
        if (document.activeElement !== document.body && !popup.current?.contains(document.activeElement)) return false
        return attempt.finalFocus?.() ?? false
      }}
        className="form-submission-panel inbox-drawer z-30 flex flex-col bg-panel text-sm outline-none [overflow-wrap:anywhere]">
        <BrandLockup />
        <Dialog.Title ref={heading} tabIndex={-1} className="inbox-heading mt-4 mb-1 outline-none">{title}</Dialog.Title>
        <Dialog.Description className={'mt-1 mb-4 ' + (retry ? 'text-danger' : 'text-muted')} role={retry ? 'alert' : undefined}>
          {description}
          {retry && attempt.error && <> {attempt.error}</>}
        </Dialog.Description>
        {!complete && <dl tabIndex={0} aria-label="Response fields" className="mt-0 mb-4 grid min-h-0 gap-3 overflow-auto overscroll-contain border-y border-border py-3">
          {Object.entries(attempt.input.values).map(([name, value]) => <div key={name} className="min-w-0">
            <dt className="text-xs font-semibold text-muted"><bdi>{String(
              Object.hasOwn(attempt.labels, name) ? attempt.labels[name] : readableLabel(name))}</bdi></dt>
            <dd className="m-0 mt-1 text-base">{Array.isArray(value) ?
              value.length ? <ol className="m-0 list-decimal ps-5">
                {value.map((entry, index) => <li key={index}>{scalarValue(entry)}</li>)}
              </ol> : <em>Empty list</em> : scalarValue(value)}</dd>
          </div>)}
        </dl>}
        {!retry && attempt.error && <p role="alert">{attempt.error}</p>}
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          {complete ? <Dialog.Close render={<Button size="form" ref={done} variant="primary" className="w-full" />}>
            {saved ? 'Done' : 'Back to form'}
          </Dialog.Close> : <>
            {retry && <Button size="form" onClick={() => dismiss(attempt)}>Discard retry</Button>}
            <Dialog.Close disabled={sending} render={<Button size="form" />}>
              {retry ? 'Close' : 'Edit'}
            </Dialog.Close>
            <Button size="form" variant="primary" focusableWhenDisabled disabled={sending} className="flex-1"
              onClick={() => void confirm(attempt)}>
              {sending ? 'Sending…' : retry ? 'Retry response' : 'Send to agent'}
            </Button>
          </>}
        </div>
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

import { useEffect, useRef, useState } from 'react'
import { Server, Laptop, MessagesSquare, Layers } from 'lucide-react'
import type { ReactNode } from 'react'
import { isRecord } from '../preview/preview-protocol'
import { IconButton, ReviewButton, buttonClass } from '../ui/review-controls'
import { transferRequest } from './use-review'

type Destination = {
  origin: string
  trusted: boolean
  publisher: string
  name: string
  organizations: { id: string, name: string }[]
}

type Transfer =
  { state: 'local' } |
  { state: 'pending', origin: string, trusted: boolean, uploaded: number } |
  { state: 'hosted', origin: string, trusted: boolean, url: string, dirty: boolean, source_available: boolean }

type Summary = { transfer: Transfer, source: string, revisions: number, threads: number, messages: number }

function validOrigin(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  try {
    const url = new URL(raw)
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === raw
  } catch { return false }
}

function destination(value: unknown): Destination {
  if (!isRecord(value) || !validOrigin(value.origin) || typeof value.trusted !== 'boolean' ||
      typeof value.publisher !== 'string' || typeof value.name !== 'string' ||
      !Array.isArray(value.organizations) || !value.organizations.every(org =>
        isRecord(org) && typeof org.id === 'string' && typeof org.name === 'string')) throw Error('Invalid destination')
  return value as Destination
}

function summary(value: unknown): Summary {
  if (!isRecord(value) || typeof value.source !== 'string' || typeof value.revisions !== 'number' ||
      typeof value.threads !== 'number' || typeof value.messages !== 'number' ||
      !isRecord(value.transfer)) throw Error('Invalid transfer state')
  const transfer = value.transfer
  if (transfer.state !== 'local' && (!validOrigin(transfer.origin) || typeof transfer.trusted !== 'boolean' ||
      !(transfer.state === 'pending' && typeof transfer.uploaded === 'number' ||
        transfer.state === 'hosted' && typeof transfer.url === 'string' &&
        transfer.url.startsWith(transfer.origin + '/reviews/') && typeof transfer.dirty === 'boolean' &&
        typeof transfer.source_available === 'boolean'))) throw Error('Invalid transfer state')
  return value as Summary
}

function SummaryRow({ icon, title, children }: { icon: ReactNode, title: string, children: ReactNode }) {
  return <div className="flex items-center gap-3 border-0 border-b border-solid border-border py-3">
    <span className="shrink-0 text-muted">{icon}</span>
    <div className="min-w-0">
      <div className="font-semibold [overflow-wrap:anywhere]">{title}</div>
      <div className="text-sm text-muted [overflow-wrap:anywhere]">{children}</div>
    </div>
  </div>
}

export function TransferPanel({ onClose, onChanged, phone }: { onClose: () => void, onChanged: () => Promise<unknown>, phone: boolean }) {
  const [data, setData] = useState<Summary>()
  const [origin, setOrigin] = useState('')
  const [target, setTarget] = useState<Destination>()
  const [organization, setOrganization] = useState('')
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [published, setPublished] = useState(false)
  const interrupted = useRef(false)
  const mounted = useRef(true)
  const running = useRef(false)

  useEffect(() => {
    mounted.current = true
    void transferRequest({ action: 'status' }).then(value => {
      if (mounted.current) setData(summary(value))
    }).catch(fail)
    return () => { mounted.current = false; interrupted.current = true }
  }, [])

  function fail(error: unknown) {
    if (mounted.current) setError(error instanceof Error ? error.message : 'Transfer unavailable. Retry.')
  }

  async function update(payload: object) {
    const next = summary(await transferRequest(payload))
    if (mounted.current) setData(next)
    void onChanged().catch(() => {})
    return next
  }

  async function run(task: () => Promise<void>) {
    if (running.current) return
    running.current = true
    interrupted.current = false
    setBusy(true)
    setError('')
    try { await task() } catch (error) {
      fail(error)
      try { await update({ action: 'status' }) } catch {}
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }

  function inspectDestination() {
    return run(async () => {
      const next = destination(await transferRequest({ action: 'destination', origin }))
      setTarget(next)
      setOrganization(next.organizations.length === 1 ? next.organizations[0]!.id : '')
      setConsent(false)
    })
  }

  async function transfer(begin: boolean) {
    await run(async () => {
      let next = data
      if (begin && target) next = await update({
        action: 'begin', origin: target.origin, trusted: target.trusted,
        publisher: target.publisher, organization: target.trusted ? null : organization,
      })
      while (next?.transfer.state === 'pending' && !interrupted.current && mounted.current) {
        next = await update({ action: 'step' })
      }
    })
  }

  const state = data?.transfer
  useEffect(() => {
    if (state?.state !== 'hosted') return
    function refreshDraft() {
      if (running.current) return
      void transferRequest({ action: 'status' }).then(value => {
        if (mounted.current && !running.current) setData(summary(value))
      }).catch(fail)
    }
    window.addEventListener('focus', refreshDraft)
    const timer = window.setInterval(refreshDraft, 4000)
    return () => { window.removeEventListener('focus', refreshDraft); clearInterval(timer) }
  }, [state?.state])
  const pending = state?.state === 'pending'
  const hosted = state?.state === 'hosted'
  const organizationName = target?.organizations.find(item => item.id === organization)?.name
  const destinationName = organizationName || target?.name || (state && state.state !== 'local' ? state.origin : '')
  const title = hosted ? published ? 'Revision published' : 'Review transferred' :
    pending ? busy ? 'Transferring review' : 'Transfer interrupted' : 'Transfer review'
  const progress = pending ? Math.min(state.uploaded, data?.revisions ?? 0) : 0

  return <aside aria-label="Transfer review" className={'z-10 flex min-h-0 flex-col overflow-auto bg-panel p-5 ' +
    (phone ? 'max-h-[56dvh] border-0 border-b border-solid border-border' : 'border-0 border-l border-solid border-border')}
    style={{ gridArea: phone ? '1 / 1' : '1 / 2' }}>
    <div className="mb-2 flex items-start justify-between gap-3">
      <h2 className="review-heading m-0 text-2xl">{title}</h2>
      <IconButton icon="close" label="Close transfer panel" onClick={() => { interrupted.current = true; onClose() }} />
    </div>
    {!data && <p className="text-sm text-muted">Loading review history…</p>}
    {data && <>
      <p className="m-0 text-sm leading-relaxed text-muted">
        {hosted ? 'The hosted instance now handles comments and revisions. Publish changes from this computer to the same review.' :
          pending ? busy ? 'Replies and revisions pause while Scena copies and verifies the history.' :
            'Your local history is safe. Retry resumes the same transfer. Cancel to reopen local replies.' :
            'Move this review, its discussion and earlier revisions to a hosted instance.'}
      </p>
      {state?.state === 'local' && <>
        <form className="mt-4 flex flex-col gap-2" onSubmit={event => { event.preventDefault(); void inspectDestination() }}>
          <label className="grid gap-1 text-sm font-semibold">
            Hosted instance
            <input className="review-field min-h-11 rounded-control px-2 text-base font-normal"
              placeholder="https://scena.example.com" type="url" required value={origin} disabled={busy}
              onChange={event => { setOrigin(event.target.value); setTarget(undefined); setConsent(false) }} />
          </label>
          <ReviewButton type="submit" disabled={busy || !origin.trim()}>Connect to instance</ReviewButton>
        </form>
        {target && !target.trusted && <label className="mt-3 grid gap-1 text-sm font-semibold">
          Organization
          <select className="review-field min-h-11 rounded-control px-2 text-base font-normal" value={organization}
            disabled={busy} onChange={event => setOrganization(event.target.value)}>
            <option value="">Select organization</option>
            {target.organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
          </select>
          <span className="font-normal text-muted">Signed in as {target.name}. Only you have access until you share it.</span>
        </label>}
        {target?.trusted && <label className="mt-3 flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" className="mt-1 size-4" checked={consent} onChange={event => setConsent(event.target.checked)} />
          <span>Anyone who can reach this private instance can access the review. I agree to transfer the complete history.</span>
        </label>}
      </>}
      <div className="my-3">
        {destinationName && <SummaryRow icon={<Server size={19} />} title={destinationName}>
          {hosted ? state.url : (state && state.state !== 'local' ? state.origin : target?.origin) + (target?.trusted || (state && state.state !== 'local' && state.trusted) ? ' · Network access' : ' · Private')}
        </SummaryRow>}
        <SummaryRow icon={<MessagesSquare size={19} />} title={data.threads + ' threads · ' + data.messages + ' comments and replies'}>
          Original quotes and target locations
        </SummaryRow>
        <SummaryRow icon={<Layers size={19} />} title={data.revisions + (hosted ? ' transferred revisions' : ' retained revisions')}>
          {hosted ? 'Local history · New revisions appear on the hosted review' : 'Includes every version cited in comments'}
        </SummaryRow>
        <SummaryRow icon={<Laptop size={19} />} title={data.source}>
          Editable source stays on this computer
        </SummaryRow>
      </div>
      {pending && <div className="mb-2">
        <progress aria-label="Transfer progress" className="block h-2 w-full" max={Math.max(1, data.revisions + 1)} value={progress} />
        <div className="mt-2 text-xs text-muted">{progress} of {data.revisions} revisions copied · {busy ? progress === data.revisions ? state.uploaded === data.revisions ? 'Copying threads and targets' : 'Verifying history' : 'Uploading revisions' : 'Upload paused'}</div>
      </div>}
      {hosted && <p className="mb-2 mt-0 text-sm text-muted">
        {!state.source_available ? 'Local source unavailable.' : state.dirty ? 'Local draft changes are ready to publish.' : 'Local source matches the last published revision.'}
      </p>}
      {error && <p role="alert" className="my-2 text-sm text-ink">{error}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        {hosted ? <>
          <a href={state.url} target="_blank" rel="noreferrer" className={buttonClass + ' inline-flex items-center justify-center px-3'}>Open hosted review</a>
          <ReviewButton primary disabled={busy || !state.dirty || !state.source_available}
            onClick={() => void run(async () => { await update({ action: 'publish' }); setPublished(true) })}>{busy ? 'Publishing…' : 'Publish revision'}</ReviewButton>
          <ReviewButton disabled={busy} onClick={() => void run(async () => { await update({ action: 'status' }) })}>Refresh draft status</ReviewButton>
        </> : pending ? busy ?
          <ReviewButton onClick={() => { interrupted.current = true }}>Interrupt upload</ReviewButton> : <>
            <ReviewButton onClick={() => void run(async () => { await update({ action: 'cancel' }) })}>Cancel</ReviewButton>
            <ReviewButton primary className="flex-1" onClick={() => void transfer(false)}>Retry transfer</ReviewButton>
          </> : <ReviewButton primary className="min-h-11 flex-1" disabled={busy || !target || (target.trusted ? !consent : !organization)}
            onClick={() => void transfer(true)}>Transfer{destinationName ? ' to ' + destinationName : ' review'} →</ReviewButton>}
      </div>
    </>}
    {!data && error && <><p role="alert" className="text-sm">{error}</p><ReviewButton disabled={busy}
      onClick={() => void run(async () => { await update({ action: 'status' }) })}>Retry</ReviewButton></>}
  </aside>
}

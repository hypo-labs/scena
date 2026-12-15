import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import { Check, CircleAlert, Clock3, Copy, Play, Scan, Send } from 'lucide-react'
import { authorHeaders } from '../author-key'
import { requestId } from '../request-id'
import type { Session } from '../access/hosted-api'
import { isRecord } from '../preview/preview-protocol'
import { composerField } from '../threads/comment-composer'
import { IconButton, ReviewButton } from '../ui/review-controls'
import { clippedBounds, rectFrom, screenPoint, worldPoint } from './geometry'
import { personName } from './marks'
import type { Board, Bounds, Camera, CanvasObject, Point, Presence } from './model'
import type { ArtifactStatus } from './artifact-card'
import { boardReviewHeaders, local, shared } from './share'
import './send-to-agent.css'

const progress = {
  expired: ['Posted and sent. Receipt expired.', Check],
  queued: ['Queued', Clock3],
  working: ['In progress', Play],
  completed: ['Completed', Check],
  failed: ['Failed', CircleAlert],
  delivery_unconfirmed: ['Delivery unconfirmed', CircleAlert],
  acknowledged: ['Acknowledged', Check],
} as const
export type RequestStatus = keyof typeof progress

export function RequestNotice({ status }: { status: RequestStatus }) {
  const [label, Glyph] = progress[status]
  return <><Glyph aria-hidden="true" />{status === 'acknowledged' ? 'Acknowledged by agent'
    : status === 'delivery_unconfirmed' || status === 'expired' ? label : 'Request ' + label.toLowerCase()}</>
}

type ReviewSource = { review: string, thread: string }
type Receipt = {
  canvasThread?: string
  source?: ReviewSource
  selection: string[], region: boolean, sender?: string, id: string, createdAt: string
  status: keyof typeof progress, message?: string, destination?: string
}
type Selection = { selection: string[], region?: Bounds, version: number }
type Context = Selection & { context_key?: string, previews: Record<string, ArtifactStatus> }
type ObservedContext = { key: string, revisions: [string, string][] }
type Payload = Selection & { discussion?: { name: string, point?: Point }, review_thread?: ReviewSource, attempt: string, observed_context: string, message?: string, agent_session?: string }
type Feedback = { text: string, kind: 'retry' | 'stale' | 'error' | 'check' }
type DraftUpdate = AgentDraft | ((current: AgentDraft) => AgentDraft)
export type AgentDraft = {
  discuss?: boolean
  context: Context
  message: string
  target: string
  observed?: ObservedContext
  attempt?: Payload
  feedback?: Feedback
}

export function observeRequest(board: Board, selection: string[], previews: Record<string, ArtifactStatus>,
  pending: boolean, region?: Bounds): Context {
  return { selection, region, version: board.version, context_key: pending ? undefined : board.context_key, previews }
}

function parseContext(value: unknown): ObservedContext | undefined {
  if (!isRecord(value) || typeof value.key !== 'string' || !/^[0-9a-f]{64}$/.test(value.key) ||
    !Array.isArray(value.revisions)) return
  const revisions: ObservedContext['revisions'] = []
  for (const entry of value.revisions) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string' || typeof entry[1] !== 'string') return
    revisions.push([entry[0], entry[1]])
  }
  return { key: value.key, revisions }
}

function parseReceipt(value: unknown, board: string): Receipt | undefined {
  if (!isRecord(value) || value.board !== board || typeof value.id !== 'string' ||
    typeof value.created_at !== 'string' || !Array.isArray(value.selection) ||
    !value.selection.every(id => typeof id === 'string')) return
  const acknowledged = typeof value.acknowledged_at === 'string'
  const status = typeof value.status === 'string' && Object.hasOwn(progress, value.status)
    ? value.status as keyof typeof progress : acknowledged ? 'acknowledged' : 'queued'
  return {
    canvasThread: typeof value.canvas_thread === 'string' ? value.canvas_thread : undefined,
    source: isRecord(value.review_thread) && typeof value.review_thread.review === 'string' && typeof value.review_thread.thread === 'string'
      ? { review: value.review_thread.review, thread: value.review_thread.thread } : undefined,
    id: value.id, createdAt: value.created_at, selection: value.selection, region: isRecord(value.region),
    sender: value.sent_by_you === true ? 'You' : typeof value.sender_name === 'string' ? value.sender_name : undefined,
    status,
    message: typeof value.message_preview === 'string' ? value.message_preview : undefined,
    destination: typeof value.agent_session === 'string'
      ? (typeof value.agent_name === 'string' && value.agent_name || 'Agent') + ' · ' + value.agent_session.slice(0, 6)
      : undefined,
  }
}

const requestApi = (board: string) => '/api/boards/' + encodeURIComponent(board) + '/requests'
const requestUnavailable = () => local && !boardReviewHeaders().Authorization

function RequestRow({ board, item, open }: { board: string, item: Receipt, open?: () => void }) {
  const [copy, setCopy] = useState<'copied' | 'manual'>()
  const [label, Symbol] = progress[item.status]
  const reference = board + '/' + item.id
  const date = new Date(item.createdAt)
  async function copyReference() {
    try {
      await navigator.clipboard.writeText(reference)
      setCopy('copied')
    } catch { setCopy('manual') }
  }
  return <li data-status={item.status}>
    <Symbol aria-hidden="true" />
    <div>
      <strong>{label}</strong>
      <time dateTime={item.createdAt} title={date.toLocaleString()}>{date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
      <small>{item.sender && item.sender + ' → '}{item.destination ?? 'Board queue'}</small>
      {item.message && <p className="line-clamp-2" title={item.message}>{item.message}</p>}
      {open && <ReviewButton className="flex items-center gap-1" onClick={open}>Open conversation</ReviewButton>}
      <small>{item.region ? 'Area' : item.selection.length + (item.selection.length === 1 ? ' object' : ' objects')}
        {' · '}{item.id.slice(0, 8)}</small>
    </div>
    <ReviewButton aria-label="Copy request reference" title="Copy request reference" onClick={() => void copyReference()}>
      {copy === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </ReviewButton>
    {copy === 'manual' && <input className="review-field col-span-full min-h-11 rounded-control px-2" aria-label="Request reference"
      autoFocus readOnly value={reference} onFocus={event => event.currentTarget.select()} />}
    {copy === 'copied' && <span className="sr-only" role="status">Reference copied</span>}
  </li>
}

export function useAgentReceipts(board: Board, enabled: boolean) {
  const [receipts, setReceipts] = useState<Receipt[]>()
  const [error, setError] = useState(false)
  const boardId = board.id
  const canRead = !shared || board.role !== 'viewer'
  const needsLauncher = requestUnavailable()
  useEffect(() => {
    if (!enabled || !canRead || needsLauncher) return
    const controller = new AbortController()
    let timer = 0
    async function refresh() {
      try {
        const response = await fetch(requestApi(boardId) + (shared ? '/mine' : ''), {
          headers: { ...boardReviewHeaders(), ...(shared && authorHeaders()) }, cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
        if (!response.ok) {
          if ([401, 403, 404].includes(response.status) && !controller.signal.aborted) setReceipts(undefined)
          throw Error()
        }
        const result: unknown = await response.json()
        if (!isRecord(result) || !Array.isArray(result.requests)) throw Error()
        if (controller.signal.aborted) return
        setReceipts(result.requests.flatMap(request => parseReceipt(request, boardId) ?? [])
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
        setError(false)
      } catch { if (!controller.signal.aborted) setError(true) }
      finally { if (!controller.signal.aborted) timer = window.setTimeout(refresh, 4000) }
    }
    void refresh()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [boardId, canRead, needsLauncher, enabled])

  return { receipts: canRead ? receipts : undefined, needsLauncher, error: canRead && error }
}

export function linkedConversation(item: Receipt, objects: CanvasObject[]) {
  if (item.canvasThread) {
    const object = objects.find(obj => obj.id === item.canvasThread && obj.kind === 'thread')
    return object ? { object, thread: undefined } : undefined
  }
  if (item.selection.length !== 1 || item.region) return
  const object = objects.find(obj => obj.id === item.selection[0])
  if (object?.kind === 'thread') return { object, thread: undefined }
  // Restrict navigation to the review actually placed in this visible card.
  if (object?.kind === 'artifact' && item.source && object.review === item.source.review) {
    return { object, thread: item.source.thread }
  }
}

export function AgentHistory({ board, onClose, onThread, onReview, hasThread }: {
  hasThread: (artifact: string, thread: string) => boolean
  board: Board, onClose: () => void, onThread: (thread: CanvasObject) => void,
  onReview?: (artifact: string, id: string) => void,
}) {
  function conversation(item: Receipt) {
    const source = linkedConversation(item, board.objects)
    if (!source) return
    const { object, thread } = source
    if (!thread) return () => onThread(object)
    if (onReview && hasThread(object.id, thread)) return () => onReview(object.id, thread)
  }
  const close = useRef<HTMLButtonElement>(null)
  const { receipts, needsLauncher, error } = useAgentReceipts(board, true)
  useLayoutEffect(() => { close.current?.focus({ preventScroll: true }) }, [])
  return <section data-agent-panel className="agent-request agent-history" aria-label="Recent requests"
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); onClose() } }}>
    <header className="agent-request-header"><h2 className="inbox-heading">Recent requests</h2>
      <IconButton ref={close} icon="close" label="Close recent requests" onClick={onClose} />
    </header>
    {shared && <p>Shows only requests sent from this browser.</p>}
    {needsLauncher ? <p>Open with <code>scena board open {board.id}</code> to view your requests.</p> :
      error && !receipts ? <p role="status">Could not load requests. Retrying…</p> :
      !receipts ? <p role="status">Loading requests…</p> :
      !receipts.length ? <p>No requests yet.</p> : <>
        {error && <p role="status">Could not refresh requests. Retrying…</p>}
        <ul>{receipts.map(item => <RequestRow key={item.id} item={item} board={board.id} open={conversation(item)} />)}</ul>
      </>}
  </section>
}

function screenBounds(bounds: Bounds, view: Camera) {
  return { ...screenPoint(bounds, view), w: bounds.w * view.zoom, h: bounds.h * view.zoom }
}

function RegionPicker({ view, cancel, choose }: {
  view: Camera, cancel: () => void, choose: (region: Bounds) => void
}) {
  const picker = useRef<HTMLDivElement>(null)
  const start = useRef<{ point: Point, view: Camera }>(undefined)
  const [area, setArea] = useState<Bounds>()
  const [keyboard, setKeyboard] = useState(false)
  const help = useId()
  useLayoutEffect(() => { picker.current?.focus({ preventScroll: true }) }, [])

  function point(event: PointerEvent) {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)) }
  }

  function select(bounds: Bounds, camera: Camera) {
    if (bounds.w < 4 || bounds.h < 4) return
    choose({ ...worldPoint(bounds, camera), w: bounds.w / camera.zoom, h: bounds.h / camera.zoom })
  }

  function onKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      cancel()
    }
    if (event.target !== event.currentTarget) return
    const { clientWidth: w, clientHeight: h } = event.currentTarget
    if (event.key === 'Enter') {
      event.preventDefault()
      if (keyboard && area) select(area, view)
      else {
        setKeyboard(true)
        setArea({ x: w / 3, y: h / 3, w: w / 3, h: h / 3 })
      }
    } else if (event.key.startsWith('Arrow')) {
      event.preventDefault()
      setKeyboard(true)
      const box = (keyboard && area) || { x: w / 3, y: h / 3, w: w / 3, h: h / 3 }
      const x = event.key === 'ArrowLeft' ? -16 : event.key === 'ArrowRight' ? 16 : 0
      const y = event.key === 'ArrowUp' ? -16 : event.key === 'ArrowDown' ? 16 : 0
      setArea(event.shiftKey ? { ...box, w: Math.max(4, Math.min(w - box.x, box.w + x)),
        h: Math.max(4, Math.min(h - box.y, box.h + y)) } :
        { ...box, x: Math.max(0, Math.min(w - box.w, box.x + x)), y: Math.max(0, Math.min(h - box.h, box.y + y)) })
    }
  }

  return <div ref={picker} tabIndex={0} className="agent-region" role="group" aria-label="Select an area" aria-describedby={help}
    data-agent-panel onKeyDown={onKey}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || (event.target instanceof Element && event.target.closest('button'))) return
      event.currentTarget.setPointerCapture(event.pointerId)
      setKeyboard(false)
      const next = point(event)
      start.current = { point: next, view }
      setArea(rectFrom(next, next))
    }}
    onPointerMove={event => { if (start.current && event.isPrimary) setArea(rectFrom(start.current.point, point(event))) }}
    onPointerCancel={() => { start.current = undefined; setArea(undefined) }}
    onPointerUp={event => {
      if (!event.isPrimary || !start.current) return
      select(rectFrom(start.current.point, point(event)), start.current.view)
      start.current = undefined
      setArea(undefined)
    }}>
    {area && <div className="agent-area-mark" aria-hidden="true" style={{ left: area.x, top: area.y, width: area.w, height: area.h }} />}
    <div className="agent-region-guide">
      <Scan aria-hidden="true" />
      <div><p>{keyboard ? 'Adjust the area, then press Enter' : 'Drag to select an area'}</p>
        <small id={help} className={keyboard ? undefined : 'sr-only'}>Arrow keys move the area. Shift + arrows resize it. Enter confirms.</small></div>
      <IconButton icon="close" label="Cancel area selection" title="Cancel area selection" onClick={cancel} />
    </div>
  </div>
}

function contextName(context: Context, objects: Map<string, CanvasObject>, threadLabel?: string) {
  if (threadLabel) return threadLabel
  if (context.region) return 'Selected area'
  const object = context.selection.length === 1 ? objects.get(context.selection[0]!) : undefined
  const label = (object?.kind === 'thread' ? object.messages?.[0]?.text : object?.text)?.trim().replace(/\s+/g, ' ')
  if (label) return label.length > 90 ? label.slice(0, 89) + '…' : label
  if (object) {
    const labels = { artifact: 'HTML artifact', thread: 'Canvas thread', note: 'Sticky note', draw: 'Drawing', rect: 'Rectangle' }
    return labels[object.kind as keyof typeof labels] ?? object.kind[0]!.toUpperCase() + object.kind.slice(1)
  }
  return context.selection.length + (context.selection.length === 1 ? ' object' : ' objects')
}

export function AgentRequest({ board, session, author, post, draft, update, objects, previews, view, size, pending, people, threadLabel, reviewSource,
  onClose, onSent, onPick, onWorking, onConflict }: {
  author: string
  post?: { reply: boolean, point?: Point, onEdit: (message: string, attempt?: string) => void }
  board: Board, session?: Session, draft: AgentDraft, update: (draft: DraftUpdate) => void, objects: Map<string, CanvasObject>,
  previews: Record<string, ArtifactStatus>,
  view: Camera, size: { w: number, h: number }, pending: boolean, people: Presence[], threadLabel?: string, reviewSource?: ReviewSource,
  onClose: () => void, onSent: (status: RequestStatus, canvasThread?: string) => void, onPick: () => void, onWorking: (working: boolean, attempt?: string) => void,
  onConflict: () => void,
}) {
  const title = useId()
  const field = useId()
  const targetInfo = useId()
  const section = useRef<HTMLElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const sending = useRef(false)
  const [working, setWorking] = useState(false)
  const [picking, setPicking] = useState(!draft.context.selection.length && !draft.context.region && !requestUnavailable())
  const { context, target, message, feedback, observed } = draft
  const { selection, region, version, context_key } = context
  const agents = people.filter(person => person.can_receive)
  const listener = local || shared ? agents.find(agent => agent.listening) : undefined
  const receiver = agents.find(agent => agent.session === target)
  const destination = session ? 'My account queue' : shared ? 'Owner’s board queue' : 'Board queue'
  const unavailable = !!target && !receiver
  const retry = feedback?.kind === 'retry'
  const missing = selection.some(id => !objects.has(id))
  const needsLauncher = requestUnavailable()
  const hasContext = !!(selection.length || region)
  const stale = !context_key || feedback?.kind === 'stale' || observed?.revisions.some(([id, revision]) =>
    [context.previews[id], previews[id]].some(preview => preview?.displayedRevision && preview.displayedRevision !== revision))
  const previewReady = observed?.revisions.every(([id, revision]) =>
    previews[id]?.phase === 'deferred' && !previews[id]?.displayedRevision ||
    previews[id]?.phase === 'ready' && previews[id]?.revision === revision)
  const previewUnavailable = observed?.revisions.some(([id]) => previews[id]?.phase === 'unavailable')
  const checking = hasContext && !!context_key && !picking && !needsLauncher && !missing && !pending && !feedback && !observed
  const discuss = !!post || !!draft.discuss
  const validComment = !discuss || !!message.trim() && message.length <= 1000
  const canSend = validComment && !working && !needsLauncher && (retry || (!pending && !missing && !stale && !unavailable && previewReady))
  const live = receiver?.listening ? receiver : !target ? listener : undefined
  const bounds = (region ? [region] : selection.flatMap(id => {
    const object = objects.get(id)
    return object ? clippedBounds(object, objects) ?? [] : []
  })).map(box => screenBounds(box, view))
  const right = Math.max(...bounds.map(box => box.x + box.w))
  const left = Math.min(...bounds.map(box => box.x))
  const above = bounds.length > 0 && Math.min(...bounds.map(box => box.y)) >= size.h / 2
  const anchor = bounds.length && right > 0 && left < size.w && {
    x: right + 365 <= size.w ? right + 12 : left >= 365 ? left - 352 : (left + right) / 2 - 170,
    y: right + 365 <= size.w || left >= 365 ? Math.min(...bounds.map(box => box.y)) : Math.max(...bounds.map(box => box.y + box.h)) + 12,
  }

  const reportContext = useEffectEvent((checked: Context, result?: ObservedContext, problem?: Feedback) => {
    update(current => current.context === checked ? { ...current, observed: result, feedback: problem } : current)
    if (problem?.kind === 'stale') onConflict()
  })
  useEffect(() => {
    if (!checking) return
    const controller = new AbortController()
    async function check() {
      try {
        const response = await fetch(requestApi(board.id) + '/context', {
          method: 'POST', headers: { ...boardReviewHeaders(), 'Content-Type': 'application/json', ...(session && { 'X-Scena-CSRF': session.csrf_token }) },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
          body: JSON.stringify({ selection, region, version, context_key }),
        })
        if (controller.signal.aborted) return
        if (response.status === 409) {
          reportContext(context, undefined, { kind: 'stale', text: 'The canvas changed. Review the context before sending.' })
        } else if ([400, 413, 422].includes(response.status)) {
          reportContext(context, undefined, { kind: 'check', text: 'Choose fewer objects or a smaller area.' })
        } else if ([401, 403, 404].includes(response.status)) {
          reportContext(context, undefined, { kind: 'check', text: 'You can no longer access this context.' })
        } else {
          if (!response.ok) throw Error()
          const result = parseContext(await response.json())
          if (!result) throw Error()
          if (!controller.signal.aborted) reportContext(context, result)
        }
      } catch {
        if (!controller.signal.aborted) reportContext(context, undefined, { kind: 'check', text: 'Could not check this context.' })
      }
    }
    void check()
    return () => controller.abort()
  }, [board.id, checking, context, context_key, region, selection, session, version])

  useLayoutEffect(() => {
    const panel = section.current
    if (!panel || picking) return
    if (window.matchMedia('(max-width: 720px), (pointer: coarse)').matches || !textarea.current || retry) panel.focus({ preventScroll: true })
    else textarea.current.focus({ preventScroll: true })
    if (threadLabel) return
    const viewport = window.visualViewport
    const measure = () => panel.style.setProperty('--agent-height', panel.offsetHeight + 'px')
    const fit = () => {
      const inset = viewport ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0
      panel.style.setProperty('--agent-keyboard-bottom', inset ? inset + 8 + 'px' : '')
      panel.style.setProperty('--agent-keyboard-height', inset ? viewport!.height - 16 + 'px' : '')
    }
    const observer = new ResizeObserver(measure)
    observer.observe(panel)
    viewport?.addEventListener('resize', fit)
    viewport?.addEventListener('scroll', fit)
    measure()
    fit()
    return () => {
      observer.disconnect()
      viewport?.removeEventListener('resize', fit)
      viewport?.removeEventListener('scroll', fit)
    }
  }, [picking, threadLabel])

  function close() { if (!sending.current) onClose() }

  async function send() {
    if (!canSend || sending.current) return
    const payload = retry ? draft.attempt : observed && {
      selection, region, version, observed_context: observed.key, attempt: requestId(),
      discussion: discuss ? { name: author, point: post?.point } : undefined,
      review_thread: reviewSource, message: message.trim() || undefined, agent_session: target || undefined,
    }
    if (!payload) return
    sending.current = true
    post?.onEdit(message, payload.attempt)
    onWorking(true)
    setWorking(true)
    const unconfirmed: Feedback = { kind: 'retry', text: 'Delivery is unconfirmed. Retry this request to check.' }
    update({ ...draft, attempt: payload, feedback: unconfirmed })
    try {
      const response = await fetch(requestApi(board.id), {
        method: 'POST', headers: { ...boardReviewHeaders(), ...authorHeaders(), 'Content-Type': 'application/json',
          ...(session && { 'X-Scena-CSRF': session.csrf_token }) },
        signal: AbortSignal.timeout(12000), body: JSON.stringify(payload),
      })
      if (response.ok) {
        const receipt = parseReceipt(await response.json(), board.id)
        if (!receipt) throw Error()
        if (payload.discussion && !receipt.canvasThread) throw Error()
        onSent(receipt.status, receipt.canvasThread)
        return
      }
      if (response.status === 410 && payload.discussion && await response.text() === 'Discussion posted; receipt expired') {
        onSent('expired')
        return
      }
      let problem: Feedback
      if (response.status === 409) {
        const ended = (await response.text()).includes('agent session is no longer available')
        problem = ended ? { kind: 'error', text: 'That agent session ended. Choose another recipient.' } :
          { kind: 'stale', text: 'The canvas changed. Review the context before sending.' }
        if (!ended) onConflict()
      } else if (response.status === 429) problem = { kind: 'error', text: 'Too many requests are waiting. Try again after an agent picks one up.' }
      else if (response.status === 422) problem = { kind: 'error', text: 'Check recent requests before sending again. This attempt may already be posted.' }
      else if (response.status === 413 || response.status === 400) problem = { kind: 'error', text: 'Choose fewer objects or a smaller area.' }
      else if ([401, 403, 404].includes(response.status)) problem = { kind: 'error', text: 'You or the agent can no longer access this context.' }
      else throw Error()
      update({ ...draft, attempt: undefined, feedback: problem })
    } catch {
      update({ ...draft, attempt: payload, feedback: unconfirmed })
    } finally {
      sending.current = false
      onWorking(false, payload.attempt)
      setWorking(false)
    }
  }

  if (picking) return <RegionPicker view={view} cancel={() => hasContext ? setPicking(false) : close()} choose={region => {
    update({ ...draft, context: observeRequest(board, [], previews, pending, region), observed: undefined, feedback: undefined })
    setPicking(false)
  }} />
  const label = contextName(context, objects, threadLabel)
  const outline = region && screenBounds(region, view)
  return <>
    {!post && outline && <div className="agent-area-mark agent-area-confirmed" aria-hidden="true"
      style={{ left: outline.x, top: `calc(var(--canvas-bar-height) + ${outline.y}px)`, width: outline.w, height: outline.h }} />}
    <section ref={section} tabIndex={-1} data-agent-panel className="agent-request" data-inline={!!threadLabel || undefined} aria-labelledby={post ? undefined : title} aria-label={post ? "Post and send" : undefined}
      data-above={above || undefined}
      style={anchor ? { '--agent-x': anchor.x + 'px', '--agent-y': anchor.y + 'px' } as CSSProperties : undefined}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close() } }}>
      <form onSubmit={event => { event.preventDefault(); void send() }}>
        {!post && <header className="agent-request-header">
          <div className="agent-request-context"><h2 className="inbox-heading" id={title}>Send to agent</h2>
            {hasContext && <span title={label}>{label}</span>}</div>
          {hasContext && !threadLabel && <ReviewButton type="button" aria-label="Select area" title={region ? 'Select a different area' : 'Select area'} disabled={working || retry || needsLauncher}
            onClick={() => { onPick(); setPicking(true) }}><Scan aria-hidden="true" /></ReviewButton>}
          <IconButton icon="close" label="Close send to agent" title="Close send to agent" disabled={working} onClick={close} />
        </header>}
        {needsLauncher ? <p role="status">Open with <code>scena board open {board.id}</code> to send requests.</p> : <>
          <label className={post ? 'mt-2 text-[.8125rem] font-semibold' : 'sr-only'} htmlFor={field}>
            {post ? post.reply ? 'Reply' : 'Comment' : 'Request message'}
          </label>
          <textarea className={composerField} ref={textarea} id={field} value={message} readOnly={working || retry} maxLength={post ? 1000 : 2000} rows={2}
            placeholder={post ? 'What should the agent do?' : 'What should the agent do? (optional)'} onChange={event => {
              const message = event.target.value
              post?.onEdit(message)
              update(current => ({ ...current, message }))
            }}
            onKeyDown={event => {
              if (post || event.key !== 'Enter' || event.shiftKey || event.altKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
              event.preventDefault()
              if (!event.repeat && canSend) event.currentTarget.form?.requestSubmit()
            }} />
          {!reviewSource && <label className="canvas-discuss-option">
            <input type="checkbox" checked={discuss} disabled={working || retry}
              onChange={event => {
                const checked = event.currentTarget.checked
                if (post) close()
                else update(current => ({ ...current, discuss: checked }))
              }} />
            {post ? 'Also send to agent' : threadLabel ? 'Post as a reply on the canvas' :
              selection.length === 1 ? 'Post as a comment on the canvas' : 'Post a comment visible to everyone on the canvas'}
          </label>}
          {discuss && !post && <small>{message.length > 1000 ? 'Shorten the comment to 1,000 characters.' :
            selection.length === 1 ? 'Anyone who can see this item can read your comment.' :
            'This pin is public to the whole board, including people without access to the selected artifacts.'}</small>}
          {feedback && !working && <p role="alert">{feedback.text}</p>}
          {!retry && missing && <p role="alert">Part of this selection was removed. {threadLabel ? 'Reopen a current thread.' : 'Select a new area.'}</p>}
          {!retry && stale && !missing && <div className="agent-stale">
            {feedback?.kind !== 'stale' && <p role="status">The canvas changed. Review this context before sending.</p>}
            <ReviewButton type="button" disabled={pending || working}
              onClick={() => update({ ...draft, context: observeRequest(board, selection, previews, pending, region),
                observed: undefined, feedback: undefined })}>Use current canvas</ReviewButton>
          </div>}
          {!retry && !stale && !missing && <>
            {checking && <p role="status">Checking context…</p>}
            {observed && !previewReady && <p role="status">{previewUnavailable ? 'A preview is unavailable.' : 'Waiting for previews…'}</p>}
            {feedback?.kind === 'check' && <ReviewButton type="button" onClick={() => update({ ...draft, feedback: undefined })}>Check again</ReviewButton>}
          </>}
          <footer>
            <div className="agent-recipient">
              {(agents.length > 0 || target) ? <select className="review-field min-h-11 rounded-control px-2" aria-label="Recipient" value={target} disabled={working || retry} aria-describedby={targetInfo}
                onChange={event => {
                  const target = event.target.value
                  update(current => ({ ...current, target, feedback: current.feedback?.kind === 'error' ? undefined : current.feedback }))
                }}>
                <option value="">{destination}</option>
                {agents.map(agent => <option key={agent.session} value={agent.session}>{personName(agent)} · {agent.session.slice(0, 6)}{agent.listening ? ' · Listening' : ''}</option>)}
                {unavailable && <option value={target}>Session ended</option>}
              </select> : <strong>{destination}</strong>}
              <small id={targetInfo}>{live ? personName(live) + ' is listening' : unavailable ? 'Choose an available recipient.' : 'Waits for agent pickup'}</small>
            </div>
            <ReviewButton primary type="submit" title={post ? 'Post and send' : 'Send request (Enter)'} disabled={!canSend}><Send aria-hidden="true" />
              {working ? 'Sending…' : retry ? 'Retry request' : discuss ? 'Post and send' : 'Send request'}</ReviewButton>
          </footer>
          {pending && !retry && <small role="status">Saving changes…</small>}
        </>}
      </form>
    </section>
  </>
}

import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { Check, CircleAlert, ClipboardCheck, Clock3, Copy, LoaderCircle, Scan, Send } from 'lucide-react'
import { authorHeaders } from '../author-key'
import { requestId } from '../request-id'
import type { Session } from '../access/hosted-api'
import { isRecord } from '../preview/preview-protocol'
import { unconfirmedWrite } from '../threads/draft-storage'
import { composerField } from '../threads/comment-composer'
import { markdownHint } from '../threads/message-markdown'
import { IconButton, ReviewButton } from '../ui/review-controls'
import { rectFrom, worldPoint } from './geometry'
import { personName } from './marks'
import type { Board, Bounds, Camera, CanvasObject, Point, Presence } from './model'
import type { ArtifactStatus } from './artifact-card'
import { boardReviewHeaders, handoffPrefix, local, shared } from './share'
import './send-to-agent.css'

const progress = {
  expired: ['Receipt expired', CircleAlert],
  queued: ['Waiting for agent', Clock3],
  working: ['Agent working', LoaderCircle],
  completed: ['Request completed', Check],
  failed: ['Request failed', CircleAlert],
  delivery_unconfirmed: ['Delivery unconfirmed', CircleAlert],
  acknowledged: ['Agent received request', ClipboardCheck],
} as const
export type RequestStatus = keyof typeof progress

export function RequestNotice({ status }: { status: RequestStatus }) {
  const [label, Glyph] = progress[status]
  return <><Glyph aria-hidden="true" />{label}</>
}

type ReviewSource = { review: string, thread: string }
type Receipt = {
  canvasThread?: string
  source?: ReviewSource
  selection: string[], region: boolean, sender?: string, id: string, createdAt: string
  status: RequestStatus, destination: string
}
type Selection = { selection: string[], region?: Bounds, version: number }
type Context = Selection & { context_key?: string, previews: Record<string, ArtifactStatus> }
type ObservedContext = { key: string, revisions: [string, string][] }
type Payload = Selection & { discussion?: { name: string, point?: Point }, review_thread?: ReviewSource, attempt: string, observed_context: string, message?: string, agent_session?: string }
type Feedback = { text: string, kind: 'retry' | 'stale' | 'error' | 'check' | 'ended' }
type DraftUpdate = AgentDraft | ((current: AgentDraft) => AgentDraft)
export type AgentDraft = {
  sendToAgent?: boolean
  context: Context
  message: string
  target: string
  rejectedSessions?: string[]
  observed?: ObservedContext
  attempt?: Payload
  feedback?: Feedback
}

// A review comment already exists when the board receives its request. Keep
// only the routing fields for an explicit retry after a lost response.
const unconfirmed: Feedback = { kind: 'retry', text: 'Delivery is unconfirmed. Retry this request to check.' }
export const handoffKey = (board: string, user: string | undefined, source: ReviewSource, selection: string[]) =>
  handoffPrefix(board, user) + JSON.stringify([source.review, source.thread, selection])

// The first send replaces this marker with its retry payload under the same key.
const pendingHandoff = JSON.stringify('pending')

export function markPendingHandoff(key: string) {
  try {
    if (sessionStorage.getItem(key) === null) sessionStorage.setItem(key, pendingHandoff)
  } catch { /* Continue the live handoff without tab storage. */ }
}

export function ResumeHandoff({ storageKey, onResume }: { storageKey: string, onResume: () => void }) {
  const [pending] = useState(() => {
    try { return sessionStorage.getItem(storageKey) === pendingHandoff }
    catch { return false }
  })
  if (!pending) return null
  return <div className="my-2 grid justify-items-start gap-1 text-sm">
    <span>Comment posted. Agent request not sent.</span>
    <ReviewButton onClick={onResume}>Resume request</ReviewButton>
  </div>
}

export function restoreHandoff(board: string, user: string | undefined, source: ReviewSource, draft: AgentDraft): AgentDraft {
  const { selection } = draft.context
  try {
    const saved: unknown = JSON.parse(sessionStorage.getItem(handoffKey(board, user, source, selection)) ?? 'null')
    if (!isRecord(saved)) return draft
    const { attempt, observed_context, version, agent_session } = saved
    const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
    if (typeof attempt !== 'string' || !uuid.test(attempt) ||
        typeof observed_context !== 'string' || !/^[0-9a-f]{64}$/.test(observed_context) ||
        typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 ||
        (agent_session !== undefined && (typeof agent_session !== 'string' || !uuid.test(agent_session)))) return draft
    return { ...draft, target: agent_session ?? '', feedback: unconfirmed,
      attempt: { attempt, observed_context, version, agent_session, selection,
        review_thread: { review: source.review, thread: source.thread } } }
  } catch { return draft }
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
    destination: typeof value.agent_session === 'string'
      ? (typeof value.agent_name === 'string' && value.agent_name || 'Agent') + ' · ' + value.agent_session.slice(0, 6)
      : 'Any available agent',
  }
}

const requestApi = (board: string) => '/api/boards/' + encodeURIComponent(board) + '/requests'
const requestUnavailable = (board?: Board) => local && (!board || !(board.local_author ?? !!boardReviewHeaders(board.id).Authorization))
const agentName = (agent: Presence) => (agent.name ? personName(agent) : 'Agent') + ' · ' + agent.session.slice(0, 6)

export function RequestProgress({ receipt }: { receipt: Receipt }) {
  const [label, StatusIcon] = progress[receipt.status]
  return <span className="agent-progress" data-status={receipt.status}>
    <StatusIcon aria-hidden="true" /><span>{label}</span>
  </span>
}

function RequestRow({ board, item, showTarget }: { board: string, item: Receipt, showTarget?: boolean }) {
  const [copy, setCopy] = useState<'copied' | 'manual'>()
  const reference = board + '/' + item.id
  const date = new Date(item.createdAt)
  async function copyReference() {
    try {
      await navigator.clipboard.writeText(reference)
      setCopy('copied')
    } catch { setCopy('manual') }
  }
  return <li>
    <div>
      <RequestProgress receipt={item} />
      <small>{item.sender && item.sender + ' · '}
        <time dateTime={item.createdAt} title={date.toLocaleString()}>{date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></small>
      <small>{item.destination}</small>
      {showTarget && <small>{item.region ? 'Area' : item.selection.length + (item.selection.length === 1 ? ' object' : ' objects')}
        {' · '}{item.id.slice(0, 8)}</small>}
    </div>
    <ReviewButton aria-label="Copy request reference" title="Copy request reference" onClick={() => void copyReference()}>
      {copy === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} {copy === 'copied' ? 'Copied' : 'Copy reference'}
    </ReviewButton>
    {copy === 'manual' && <input className="review-field col-span-full min-h-11 rounded-control px-2" aria-label="Request reference"
      autoFocus readOnly value={reference} onFocus={event => event.currentTarget.select()} />}
    {copy === 'copied' && <span className="sr-only" role="status">Reference copied</span>}
  </li>
}

export function useAgentReceipts(board: Board | undefined, enabled: boolean, refreshKey?: unknown) {
  const [state, setState] = useState<{ board: string, receipts?: Receipt[], error: boolean }>()
  const boardId = board?.id
  const canRead = !!board && (!shared || board.role !== 'viewer')
  const needsLauncher = requestUnavailable(board)
  useEffect(() => {
    if (!boardId || !enabled || !canRead || needsLauncher) return
    const id = boardId
    const controller = new AbortController()
    let timer = 0
    async function refresh() {
      try {
        const response = await fetch(requestApi(id) + (shared ? '/mine' : ''), {
          headers: { ...boardReviewHeaders(id), ...(shared && authorHeaders()) }, cache: 'no-store',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
        if (!response.ok) {
          if (!controller.signal.aborted && [401, 403, 404].includes(response.status)) {
            setState({ board: id, error: true })
            return
          }
          throw Error()
        }
        const result: unknown = await response.json()
        if (!isRecord(result) || !Array.isArray(result.requests)) throw Error()
        if (controller.signal.aborted) return
        const receipts = result.requests.flatMap(request => parseReceipt(request, id) ?? [])
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        setState({ board: id, receipts, error: false })
      } catch {
        if (!controller.signal.aborted) setState(current => ({
          board: id, error: true, receipts: current?.board === id ? current.receipts : undefined,
        }))
      }
      finally { if (!controller.signal.aborted) timer = window.setTimeout(refresh, 4000) }
    }
    void refresh()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [boardId, canRead, needsLauncher, enabled, refreshKey])

  const result = canRead && !needsLauncher && state?.board === boardId ? state : undefined
  return { receipts: result?.receipts, needsLauncher, canRead, error: !!result?.error }
}

export function receiptsForThread(receipts: Receipt[] | undefined, target: { canvasThread: string } | ReviewSource) {
  return receipts?.filter(item => {
    if ('canvasThread' in target) {
      const selectedThread = !item.source && !item.region && item.selection.length === 1 ? item.selection[0] : undefined
      return target.canvasThread === (item.canvasThread ?? selectedThread)
    }
    return !item.canvasThread && item.source?.review === target.review && item.source.thread === target.thread
  }) ?? []
}

export function ThreadRequestStatus({ board, receipts }: { board: string, receipts: Receipt[] }) {
  const latest = receipts[0]
  if (!latest) return null
  return <details className="agent-thread-status min-w-0 text-xs">
    <summary className="cursor-pointer" aria-label={'Agent request: ' + progress[latest.status][0]}>
      <span role="status" className="agent-thread-progress">
        <RequestProgress receipt={latest} />
      </span>
    </summary>
    <ul className="agent-receipts text-left" aria-label="Agent requests">
      {receipts.map(item => <RequestRow key={item.id} item={item} board={board} />)}
    </ul>
  </details>
}

export function UnlinkedRequests({ board, receipts }: { board: string, receipts: Receipt[] }) {
  if (!receipts.length) return null
  return <section aria-label="Requests without a thread" className="mt-4">
    <h3 className="m-0 mb-1 text-xs font-semibold text-ink">Requests without a thread</h3>
    <ul className="agent-receipts">
      {receipts.map(item => <RequestRow key={item.id} item={item} board={board} showTarget />)}
    </ul>
  </section>
}

export function RegionPicker({ view, cancel, choose }: {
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

export function requestReadiness({ context, observed, feedback }: AgentDraft, objects: Map<string, CanvasObject>,
  previews: Record<string, ArtifactStatus>) {
  const { selection, context_key } = context
  const missing = selection.some(id => !objects.has(id))
  const stale = !context_key || feedback?.kind === 'stale' || observed?.revisions.some(([id, revision]) =>
    [context.previews[id], previews[id]].some(preview => preview?.displayedRevision && preview.displayedRevision !== revision))
  const previewReady = observed?.revisions.every(([id, revision]) =>
    previews[id]?.phase === 'deferred' && !previews[id]?.displayedRevision ||
    previews[id]?.phase === 'ready' && previews[id]?.revision === revision)
  const previewUnavailable = observed?.revisions.some(([id]) => previews[id]?.phase === 'unavailable')
  return { missing, stale, previewReady, previewUnavailable, blocked: !!(missing || stale || previewUnavailable || feedback) }
}

export function AgentRequest({ board, session, author, post, draft, update, objects, previews, pending, people, reviewSource,
  automatic, publicContext, onClose, onSent, onWorking, onConflict }: {
  author: string
  post?: { reply: boolean, point?: Point, onEdit: (message: string, attempt?: string) => void, onPost: (message: string) => void }
  board: Board, session?: Session, draft: AgentDraft, update: (draft: DraftUpdate) => void, objects: Map<string, CanvasObject>,
  previews: Record<string, ArtifactStatus>,
  pending: boolean, people: Presence[], reviewSource?: ReviewSource, automatic?: boolean, publicContext?: boolean,
  onClose: () => void, onSent: (status: RequestStatus, canvasThread?: string) => void, onWorking: (working: boolean, attempt?: string) => void,
  onConflict: () => void,
}) {
  const title = useId()
  const field = useId()
  const targetInfo = useId()
  const choicesId = useId()
  const section = useRef<HTMLElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  const chooseAgent = useRef<HTMLButtonElement>(null)
  const sendOption = useRef<HTMLInputElement>(null)
  const sending = useRef(false)
  const [working, setWorking] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [replyFocused, setReplyFocused] = useState(false)
  const replyPointer = useRef(false)
  const autoStarted = useRef(false)
  const { context, target, message, feedback, observed } = draft
  const { selection, region, version, context_key } = context
  const agents = people.filter(person => person.can_receive && !draft.rejectedSessions?.includes(person.session))
  const receiver = agents.find(agent => agent.session === target)
  const unavailable = !!target && (!receiver || feedback?.kind === 'ended')
  const retry = feedback?.kind === 'retry'
  const { missing, stale, previewReady, previewUnavailable } = requestReadiness(draft, objects, previews)
  const needsLauncher = requestUnavailable(board)
  const delivery = !post || !!draft.sendToAgent
  const reply = !!post?.reply
  const expanded = !reply || replyFocused || !!message || delivery || working
  const forward = !post && !reviewSource && !automatic
  const checking = delivery && !!context_key && !needsLauncher && !missing && !pending && !feedback && !observed
  const validComment = !post || !!message.trim() && message.length <= 1000
  const canSend = validComment && !working && !needsLauncher && (retry || (!pending && !missing && !stale && !unavailable && previewReady))
  const canSubmit = delivery ? canSend : validComment && !missing
  const defaultHint = session ? 'Waits for one of your agents.' : shared ? 'Goes to the board owner’s agents.' :
    agents.length > 0 ? 'Any available agent on this board can pick it up.' : 'No agent connected. The request will wait on this board.'
  const canChoose = delivery && !needsLauncher && (agents.length > 0 || !!target)
  const chooser = canChoose && <ReviewButton ref={chooseAgent} type="button" className="agent-choose"
    aria-expanded={choosing} aria-controls={choosing ? choicesId : undefined} disabled={working || retry}
    onClick={() => setChoosing(current => !current)}>{target ? 'Change agent' : 'Choose agent'}</ReviewButton>

  function setDelivery(checked: boolean) {
    setChoosing(false)
    update(current => ({ ...current, sendToAgent: checked, target: '',
      feedback: current.feedback?.kind === 'error' || current.feedback?.kind === 'ended' ? undefined : current.feedback }))
  }

  useEffect(() => {
    if (!reply) return
    let timer = 0
    function pointerDown() {
      window.clearTimeout(timer)
      replyPointer.current = true
    }
    function pointerFinished(event: Event) {
      if (!replyPointer.current) return
      const inside = event.target instanceof Node && form.current?.contains(event.target)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        replyPointer.current = false
        if (!inside) {
          const active = document.activeElement
          if (active instanceof HTMLElement && form.current?.contains(active)) active.blur()
          setReplyFocused(false)
        }
      }, 0)
    }
    const keyDown = () => { window.clearTimeout(timer); replyPointer.current = false }
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('click', pointerFinished, true)
    document.addEventListener('pointercancel', pointerFinished, true)
    document.addEventListener('keydown', keyDown, true)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('click', pointerFinished, true)
      document.removeEventListener('pointercancel', pointerFinished, true)
      document.removeEventListener('keydown', keyDown, true)
    }
  }, [reply])

  function selectAgent(next: string) {
    update(current => ({ ...current, target: next,
      feedback: current.feedback?.kind === 'error' || current.feedback?.kind === 'ended' ? undefined : current.feedback }))
    setChoosing(false)
    if (next || agents.length) chooseAgent.current?.focus()
    else (sendOption.current ?? section.current)?.focus()
  }

  useLayoutEffect(() => {
    if (canChoose || !choosing) return
    setChoosing(false)
    if (document.activeElement === document.body) (sendOption.current ?? section.current)?.focus()
  }, [canChoose, choosing])

  const forgetDepartedSessions = useEffectEvent(() => {
    const rejected = draft.rejectedSessions
    if (!rejected?.length) return
    const remaining = rejected.filter(id => people.some(person => person.session === id && person.can_receive))
    if (remaining.length !== rejected.length) update(current => ({ ...current, rejectedSessions: remaining }))
  })
  useEffect(() => { forgetDepartedSessions() }, [people, draft.rejectedSessions])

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
          method: 'POST', headers: { ...boardReviewHeaders(board.id), 'Content-Type': 'application/json', ...(session && { 'X-Scena-CSRF': session.csrf_token }) },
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
    if (post && !post.reply && textarea.current && !window.matchMedia('(max-width: 720px), (pointer: coarse)').matches) {
      textarea.current.focus({ preventScroll: true })
    } else if (!post) section.current?.focus({ preventScroll: true })
  }, [post?.reply])

  function close() { if (!sending.current) onClose() }

  function collapseReply() {
    if (!reply) return
    setReplyFocused(false)
    if (section.current?.contains(document.activeElement)) section.current.focus({ preventScroll: true })
  }

  async function send() {
    if (!canSend || sending.current) return
    const payload = retry ? draft.attempt : observed && {
      selection, region, version, observed_context: observed.key, attempt: requestId(),
      discussion: post ? { name: author, point: post.point } : undefined,
      review_thread: reviewSource, message: post ? message.trim() : undefined, agent_session: target || undefined,
    }
    if (!payload) return
    sending.current = true
    post?.onEdit(message, payload.attempt)
    onWorking(true)
    setWorking(true)
    const key = reviewSource && handoffKey(board.id, session?.user.id, reviewSource, payload.selection)
    if (key) {
      const { attempt, observed_context, version, agent_session } = payload
      try { sessionStorage.setItem(key, JSON.stringify({ attempt, observed_context, version, agent_session })) } catch {}
    }
    function clearAttempt() {
      if (key) try { sessionStorage.removeItem(key) } catch {}
    }
    update({ ...draft, attempt: payload, feedback: unconfirmed })
    try {
      const response = await fetch(requestApi(board.id), {
        method: 'POST', headers: { ...boardReviewHeaders(board.id), ...authorHeaders(), 'Content-Type': 'application/json',
          ...(session && { 'X-Scena-CSRF': session.csrf_token }) },
        signal: AbortSignal.timeout(12000), body: JSON.stringify(payload),
      })
      if (response.ok) {
        const receipt = parseReceipt(await response.json(), board.id)
        if (!receipt) throw Error()
        if (payload.discussion && !receipt.canvasThread) throw Error()
        collapseReply()
        clearAttempt()
        onSent(receipt.status, receipt.canvasThread)
        return
      }
      if (response.status === 410 && (payload.discussion || payload.review_thread) &&
          await response.text() === 'Discussion posted; receipt expired') {
        clearAttempt()
        collapseReply()
        onSent('expired')
        return
      }
      // A rejected retry may never reach the receipt lookup. Keep the exact
      // attempt even if the original request already changed the canvas.
      if (unconfirmedWrite(response.status, retry)) {
        const feedback: Feedback = [401, 403, 404].includes(response.status)
          ? { kind: 'retry', text: 'Restore access before retrying this request.' }
          : response.status === 429
            ? { kind: 'retry', text: 'Too many requests. Wait before retrying this request.' }
            : unconfirmed
        update({ ...draft, attempt: payload, feedback })
        return
      }
      let problem: Feedback
      if (response.status === 409) {
        const ended = (await response.text()).includes('agent session is no longer available')
        problem = ended ? { kind: 'ended', text: 'Session ended. Choose another agent or use the default.' } :
          { kind: 'stale', text: 'The canvas changed. Review the context before sending.' }
        if (!ended) onConflict()
      } else if (response.status === 429) problem = { kind: 'error', text: 'Too many requests are waiting. Try again after an agent picks one up.' }
      else if (response.status === 422) problem = { kind: 'error', text: 'Check the inbox before retrying. This attempt may already be posted.' }
      else if (response.status === 413 || response.status === 400) problem = { kind: 'error', text: 'Choose fewer objects or a smaller area.' }
      else if ([401, 403, 404].includes(response.status)) problem = { kind: 'error', text: 'You or the agent can no longer access this context.' }
      else throw Error()
      // A first rejection leaves the saved HTML comment waiting for an explicit send.
      if (key && [401, 403, 404, 409, 429].includes(response.status)) {
        try { sessionStorage.setItem(key, pendingHandoff) } catch {}
      } else clearAttempt()
      update({ ...draft, attempt: undefined, feedback: problem,
        rejectedSessions: problem.kind === 'ended' && payload.agent_session
          ? [...(draft.rejectedSessions ?? []), payload.agent_session] : draft.rejectedSessions })
    } catch {
      update({ ...draft, attempt: payload, feedback: unconfirmed })
    } finally {
      sending.current = false
      onWorking(false, payload.attempt)
      setWorking(false)
    }
  }

  const sendAutomatically = useEffectEvent(() => {
    autoStarted.current = true
    void send()
  })
  useEffect(() => {
    if (automatic && canSend && !retry && !autoStarted.current) sendAutomatically()
  }, [automatic, canSend, retry])

  const postLabel = post?.reply ? 'Post reply' : 'Post comment'
  const deliveryOption = !needsLauncher && <label className="canvas-discuss-option">
    <input ref={sendOption} type="checkbox" checked={delivery} disabled={working || retry}
      onChange={event => setDelivery(event.target.checked)} />
    Send to agent
  </label>
  const submitButton = <ReviewButton primary type="submit" disabled={!canSubmit} aria-describedby={delivery && !needsLauncher ? targetInfo : undefined}>
    {delivery && <Send aria-hidden="true" />}
    {working ? 'Sending…' : retry ? 'Retry request' : delivery ? post ? 'Post and send' : 'Send request' : postLabel}
  </ReviewButton>
  return <section ref={section} tabIndex={-1} data-agent-panel className="agent-request" data-reply={reply || undefined} data-expanded={reply && expanded || undefined}
    data-forward={forward || undefined}
    aria-labelledby={post ? undefined : title}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) { event.stopPropagation(); return }
      if (!post) { event.preventDefault(); close() }
      else if (reply && expanded && !message && !working && !retry) {
        event.preventDefault()
        if (delivery) setDelivery(false)
        collapseReply()
      }
    }}>
    <form ref={form} onFocus={reply ? () => setReplyFocused(true) : undefined}
      onBlur={reply ? event => {
        // Leave controls in place until the pointer click has activated its target.
        if (replyPointer.current) return
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setReplyFocused(false)
      } : undefined}
      onSubmit={event => {
      event.preventDefault()
      if (!canSubmit) return
      if (delivery) void send()
      else {
        post?.onPost(message.trim())
        collapseReply()
      }
    }}>
      {!post && <header className="agent-request-header">
        <h2 className="inbox-heading" id={title}>{forward ? 'Send conversation to agent?' : 'Send conversation'}</h2>
        {!forward && <IconButton icon="close" label="Close send to agent" title="Close send to agent" disabled={working} onClick={close} />}
      </header>}
      {forward && <p>Only posted messages are included. Your draft stays here.</p>}
      {post && <>
        <label className={reply ? 'sr-only' : 'mt-2 text-sm font-semibold'} htmlFor={field}>{reply ? 'Reply' : 'Comment'}</label>
        <textarea className={composerField} ref={textarea} id={field} value={message} readOnly={working || retry} maxLength={1000} rows={expanded ? 2 : 1}
          aria-describedby={!reply || expanded ? field + '-markdown' : undefined}
          placeholder={post.reply ? 'Add a reply…' : 'What should change?'} onChange={event => {
            const text = event.target.value
            post.onEdit(text)
            update(current => ({ ...current, message: text }))
          }}
          onKeyDown={event => {
            if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
              event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
            event.preventDefault()
            if (!event.repeat && canSubmit) event.currentTarget.form?.requestSubmit()
          }} />
        {(!reply || expanded) && <small id={field + '-markdown'}>{markdownHint}</small>}
        {!reply && !needsLauncher && <div className="agent-delivery-controls">
          {deliveryOption}
          {chooser}
        </div>}
        {publicContext && <small>Anyone who can see this board can read this comment.</small>}
      </>}
      {reply && expanded && <footer>{deliveryOption}{submitButton}</footer>}
      {!post && automatic && !working && !canSend && <p>Comment posted. Agent delivery is pending.</p>}
      {delivery && needsLauncher && <p role="status">Open with <code>scena canvas open {board.id} --local</code> to send requests.</p>}
      {delivery && !needsLauncher && <>
        {feedback && feedback.kind !== 'ended' && !working && <p role="alert">{feedback.text}</p>}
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
      </>}
      {!retry && missing && <p role="alert">Part of this selection was removed.</p>}
      {delivery && !needsLauncher && <div className="agent-recipient">
        {(!post || reply) && chooser && <div className="agent-delivery-controls justify-end">{chooser}</div>}
        <small id={targetInfo} aria-live="polite">{unavailable ? 'Selected session · ' + target.slice(0, 6) : receiver ?
          'Only ' + agentName(receiver) + (receiver.listening ? ' · Listening' : ' · Not listening') : defaultHint}</small>
        {unavailable && !retry && <p role="alert">Session ended. Choose another agent or use the default.</p>}
        {canChoose && choosing && <div className="agent-choices" id={choicesId} role="group" aria-label="Agent choices">
          <ReviewButton type="button" aria-pressed={!target} disabled={working || retry} onClick={() => selectAgent('')}>
            <span>Any available agent</span><small>{defaultHint}</small>
          </ReviewButton>
          {agents.map(agent => <ReviewButton key={agent.session} type="button" aria-pressed={agent.session === target}
            disabled={working || retry} onClick={() => selectAgent(agent.session)}>
            <span>{agentName(agent)}</span>
            <small>Only this session · {agent.listening ? 'Listening' : 'Not listening'}</small>
          </ReviewButton>)}
        </div>}
      </div>}
      {!reply && <footer>
        {forward && <ReviewButton type="button" disabled={working} onClick={close}>Cancel</ReviewButton>}
        {submitButton}
      </footer>}
      {delivery && pending && !retry && <small role="status">Saving changes…</small>}
    </form>
  </section>
}

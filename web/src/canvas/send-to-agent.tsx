import { useEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { Bot, Check, Clock3, Scan, Send, X } from 'lucide-react'
import { requestId } from '../request-id'
import type { Session } from '../access/hosted-api'
import { ReviewButton } from '../ui/review-controls'
import { rectFrom, worldPoint } from './geometry'
import { personName } from './marks'
import type { Board, Bounds, Camera, Point, Presence } from './model'
import { boardReviewHeaders, local, shared } from './share'
import './send-to-agent.css'

type Context = { selection: string[], region?: Bounds }
type Receipt = Context & { sender_name?: string, sent_by_you?: boolean, id: string, created_at: string, acknowledged_at?: string }

function RegionPicker({ view, cancel, choose }: {
  view: Camera, cancel: () => void, choose: (region: Bounds) => void
}) {
  const start = useRef<Point | undefined>(undefined)
  const [area, setArea] = useState<Bounds>()
  function point(event: PointerEvent) {
    const rect = event.currentTarget.getBoundingClientRect()
    return { x: Math.max(0, Math.min(rect.width, event.clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, event.clientY - rect.top)) }
  }
  return <div className="agent-region" role="dialog" aria-label="Select an area"
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest('button')) return
      event.currentTarget.setPointerCapture(event.pointerId)
      start.current = point(event)
    }}
    onPointerMove={event => { if (start.current && event.isPrimary) setArea(rectFrom(start.current, point(event))) }}
    onPointerCancel={cancel}
    onPointerUp={event => {
      if (!event.isPrimary || !start.current) return
      const end = point(event)
      const bounds = rectFrom(start.current, end)
      if (bounds.w >= 4 && bounds.h >= 4) choose(rectFrom(worldPoint(start.current, view), worldPoint(end, view)))
      start.current = undefined
      setArea(undefined)
    }}>
    {area && <div className="canvas-marquee" style={{ left: area.x, top: area.y, width: area.w, height: area.h }} />}
    <button type="button" className="canvas-follow" onClick={cancel}>Drag to select an area <X size={16} /></button>
  </div>
}

export function AgentRequest({ board, session, context, view, pending, people, initialMessage, onClose }: {
  initialMessage?: string, board: Board, session?: Session, context: Context, view: Camera, pending: boolean, people: Presence[], onClose: () => void
}) {
  const api = '/api/boards/' + encodeURIComponent(board.id) + '/requests'
  const dialog = useRef<HTMLDialogElement>(null)
  const [area, setArea] = useState(context)
  const [picking, setPicking] = useState(false)
  const [target, setTarget] = useState('')
  const [message, setMessage] = useState(initialMessage ?? '')
  const [error, setError] = useState('')
  const [working, setWorking] = useState(false)
  const [sent, setSent] = useState<Receipt>()
  const [receipts, setReceipts] = useState<Receipt[]>()
  const [version, setVersion] = useState(board.version)
  const attempt = useRef<{ key: string, id: string } | undefined>(undefined)
  const needsLauncher = local && !boardReviewHeaders().Authorization
  const agents = people.filter(person => person.can_receive)
  const listener = session ? undefined : agents.find(agent => agent.listening)
  const destination = session ? 'My account queue' : shared ? "Owner’s board queue" : 'Board queue'
  const receiver = agents.find(agent => agent.session === target)
  const live = target ? receiver?.listening : listener
  const missing = area.selection.some(id => !board.objects.some(object => object.id === id))
  const unavailable = target && !agents.some(person => person.session === target)
  const current = sent && (receipts?.find(item => item.id === sent.id) ?? sent)
  const count = area.selection.length

  useEffect(() => {
    if (picking) return
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [picking])

  useEffect(() => {
    if (shared || picking || needsLauncher) return
    const controller = new AbortController()
    async function refresh() {
      try {
        const response = await fetch(api, { headers: boardReviewHeaders(), cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw Error()
        const result = await response.json()
        if (!controller.signal.aborted) setReceipts(result.requests)
      } catch { if (!controller.signal.aborted) setReceipts(undefined) }
    }
    void refresh()
    const timer = setInterval(refresh, 4000)
    return () => { controller.abort(); clearInterval(timer) }
  }, [api, sent, picking, needsLauncher])

  async function send() {
    if (working || pending || needsLauncher || missing || (!count && !area.region)) return
    setWorking(true)
    setError('')
    const data = { ...area, version, message: message.trim() || undefined, agent_session: target || undefined }
    const key = JSON.stringify(data)
    if (attempt.current?.key !== key) attempt.current = { key, id: requestId() }
    try {
      const response = await fetch(api, {
        method: 'POST', headers: { ...boardReviewHeaders(), 'Content-Type': 'application/json', ...(session && { 'X-Scena-CSRF': session.csrf_token }) },
        signal: AbortSignal.timeout(12000), body: JSON.stringify({ attempt: attempt.current.id, ...data }),
      })
      if (response.status === 409) {
        setVersion(board.version)
        return setError('The canvas or agent changed. Check the selection and recipient before sending again.')
      }
      if (response.status === 429) return setError('The queue is full. Wait for an agent to acknowledge a request.')
      if (response.status === 413 || response.status === 400) return setError('Choose fewer objects or a smaller area.')
      if (response.status === 403) return setError('You or the agent no longer have access to this selection.')
      if (!response.ok) throw Error()
      setSent(await response.json())
    } catch { setError('Could not confirm delivery. Retry to check this request.') }
    finally { setWorking(false) }
  }

  if (picking) return <RegionPicker view={view} cancel={() => setPicking(false)} choose={region => {
    setArea({ selection: [], region })
    setVersion(board.version)
    setPicking(false)
  }} />
  return <dialog className="agent-request" ref={dialog} aria-labelledby="agent-title" onCancel={onClose}>
    <form onSubmit={event => { event.preventDefault(); void send() }}>
      <header><Bot size={19} /><h2 id="agent-title">Send to agent</h2>
        <ReviewButton type="button" aria-label="Close" onClick={onClose}><X size={17} /></ReviewButton></header>
      {current ? <>
        <p role="status">{current.acknowledged_at ? 'Acknowledged by agent' : 'Request queued'}</p>
        <p>{live ? 'The dispatcher delivers one request at a time.' : 'The request stays in the queue until an agent picks it up.'}</p>
        <footer><ReviewButton type="button" primary onClick={onClose}>Done</ReviewButton></footer>
      </> : <>
        <div className="agent-context">
          <span>{area.region ? 'Selected area' : count ? count + (count === 1 ? ' object' : ' objects') : 'No selection'}</span>
          {!initialMessage && <ReviewButton type="button" disabled={working} onClick={() => setPicking(true)}><Scan size={16} />Select area</ReviewButton>}
        </div>
        {(agents.length > 0 || target) && <label>Recipient
          <select value={target} disabled={working} onChange={event => setTarget(event.target.value)}>
            <option value="">{destination}{listener ? ' · ' + personName(listener) + ' listening' : ''}</option>
            {agents.map(agent => <option key={agent.session} value={agent.session}>{personName(agent)} · {agent.session.slice(0, 6)} · {agent.listening ? "Listening" : "Session queue"}</option>)}
            {unavailable && <option value={target}>Session ended</option>}
          </select>
        </label>}
        <p className="agent-delivery">{live ? 'Automatic delivery to ' + personName(receiver ?? listener!) :
          (target ? 'Session queue' : destination) + ' · Requires a watcher or manual pickup'}</p>
        <label>What should the agent do?
          <textarea autoFocus value={message} disabled={working} onChange={event => setMessage(event.target.value)}
            maxLength={2000} rows={3} placeholder="Add a message (optional)"
            onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') event.currentTarget.form?.requestSubmit() }} />
        </label>
        {needsLauncher && <p role="status">To send requests, open this canvas with <code>scena board open {board.id}</code>.</p>}
        {error && <p role="alert">{error}</p>}
        {missing && <p role="alert">Part of this selection was removed. Choose a new area.</p>}
        <footer><span>{pending ? 'Saving changes…' : 'Queues one request'}</span>
          <ReviewButton primary type="submit" disabled={working || pending || needsLauncher || !!unavailable || missing || (!count && !area.region)}>
            <Send size={15} />{working ? 'Sending…' : 'Send request'}</ReviewButton></footer>
      </>}
      {!!receipts?.length && <details><summary>Recent requests · {receipts.filter(item => !item.acknowledged_at).length} pending</summary>
        {receipts.slice(0, 10).map(item => <div key={item.id}>
          {item.acknowledged_at ? <Check size={15} /> : <Clock3 size={15} />}
          {item.sender_name || (item.sent_by_you ? 'You' : 'Guest')} · {item.acknowledged_at ? 'Acknowledged' : 'Queued'} · {item.region ? 'Area' : item.selection.length + ' selected'}
          <time>{new Date(item.created_at).toLocaleTimeString()}</time></div>)}
      </details>}
    </form>
  </dialog>
}

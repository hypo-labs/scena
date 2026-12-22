import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { requestId } from '../request-id'
import type { Snapshot } from '../review/use-review'
import { geometryBatchSize, observationQuery, previewMessage } from './preview-protocol'
import type { AttachmentStatus, Box, DraftCapture, GeometryMeasurement, PreviewCommand, PreviewSelection,
  PreviewTheme, RevealBoundary, SubmissionProposal, SubmissionResult, Target, TargetGeometry } from './preview-protocol'

export type PreviewMode = 'browse' | 'element' | 'text'
type Phase = { state: 'loading' | 'ready' | 'timeout' } | { state: 'blocked', resource: string }
type Session = {
  phase: Phase, document: string | null, revealRequest: string,
  theme?: 'v1',
  modeRequest?: { request: string, focus: boolean },
  selection?: PreviewSelection | null,
  captureRequest?: { request: string, id: number },
  draftOutline?: string,
}
type Highlight = { boxes: Box[], hint: string, glide: boolean }
type Observation = { request: string, revision: string, status: AttachmentStatus | 'unavailable' }
export type MeasurementTarget = GeometryMeasurement & { thread: string }
type Measurement = {
  key: string
  remaining: MeasurementTarget[]
  results: Map<string, TargetGeometry>
  batch: MeasurementTarget[]
  request: string
  outline?: Box[]
  outlineInvalidated?: true
}
type Geometry = { key: string, results: ReadonlyMap<string, TargetGeometry>, outline?: Box[] }

const initialPhase: Phase = { state: 'loading' }
const noGeometry = new Map<string, TargetGeometry>()

function readPreviewTheme(root: HTMLElement): PreviewTheme | null {
  const css = getComputedStyle(root)
  const color = (role: string) => css.getPropertyValue('--margin-' + role).trim()
  const colors = {
    action: color('action'), 'on-action': color('on-action'), paper: color('paper'),
    text: color('text'), panel: color('panel'), border: color('border'),
  }
  return Object.values(colors).every(value => /^#[0-9a-f]{6}$/i.test(value)) ? colors : null
}

export const targetStates: Record<AttachmentStatus, string> = {
  attached: 'Attached',
  hidden: 'Target hidden',
  ambiguous: 'Location unconfirmed',
  removed: 'Target removed',
}

type PreviewEvents = {
  onSubmit?: (proposal: SubmissionProposal) => void
  onNavigate?: (destination: string) => void
  presentationActive?: boolean
  onReset: () => void
  onBrowse: () => void
  onEscape?: () => void
  onPick: (target: Target) => void
  onCapture: (target: Target | null, capture: string) => void
  onObservation: (observation: Observation) => void
}

export function usePreviewBridge(revision: string | undefined, targets: MeasurementTarget[], events: PreviewEvents, connect?: string) {
  const [reload, setReload] = useState(0)
  const [closed, setClosed] = useState(false)
  const [mode, setMode] = useState<PreviewMode>('browse')
  const [modeTransition, setModeTransition] = useState({ pending: false, focus: false })
  const [reportedPhase, setPhase] = useState<{ generation: string, phase: Phase }>()
  const [sessionId, setSessionId] = useState<string>()
  const [selection, setSelection] = useState<PreviewSelection | null>(null)
  const [highlight, setHighlight] = useState<Highlight | null>(null)
  const [attachment, setAttachment] = useState('')
  const [geometry, setGeometry] = useState<Geometry>()
  const frame = useRef<HTMLIFrameElement>(null)
  const session = useRef<Session>({ document: null, phase: initialPhase, revealRequest: '' })
  const lifetime = useRef<MessagePort | null>(null)
  const observations = useRef(new Map<string, number>())
  const timer = useRef<number | undefined>(undefined)
  const revealTimer = useRef<number | undefined>(undefined)
  const modeTimer = useRef<number | undefined>(undefined)
  const measureTimer = useRef<number | undefined>(undefined)
  const batchTimeout = useRef<number | undefined>(undefined)
  const measureAgain = useRef(false)
  const measurement = useRef<Measurement | null>(null)
  const generation = revision + '-' + reload + (connect ? '-' + connect : '') + (events.onSubmit ? '-submit' : '')
  const phase = reportedPhase?.generation === generation ? reportedPhase.phase : initialPhase
  const geometryKey = JSON.stringify([generation, sessionId, targets])

  function send(message: PreviewCommand) {
    frame.current?.contentWindow?.postMessage(
      JSON.stringify({ generation, document: session.current.document, ...message }), '*')
  }

  function applyMode(next: PreviewMode, focus: boolean, capture: DraftCapture | null = null) {
    const active = session.current
    if (!active.document || active.phase.state !== 'ready') return
    const request = requestId()
    active.modeRequest = { request, focus }
    active.draftOutline = capture ? request : undefined
    setModeTransition({ pending: true, focus: false })
    clearTimeout(modeTimer.current)
    modeTimer.current = window.setTimeout(() => {
      if (session.current !== active || active.modeRequest?.request !== request) return
      active.modeRequest = undefined
      showPhase({ state: 'timeout' })
    }, 5000)
    send({ type: 'mode', inspect: next !== 'browse', text: next === 'text', capture, request })
  }

  function changeMode(next: PreviewMode, focusPreview = next !== 'browse', capture: DraftCapture | null = null) {
    clearTimeout(revealTimer.current)
    const active = session.current
    active.revealRequest = ''
    active.captureRequest = undefined
    active.selection = null
    active.draftOutline = undefined
    setSelection(null)
    setHighlight(null)
    setAttachment('')
    setMode(next)
    applyMode(next, focusPreview, capture)
  }

  function captureSelection(selectionId: number) {
    const active = session.current
    if (active.phase.state !== 'ready' || active.modeRequest || active.selection?.id !== selectionId) return
    const request = requestId()
    active.captureRequest = { request, id: selectionId }
    send({ type: 'capture-selection', id: selectionId, request })
  }

  function setSelectionFocus(id: number, focused: boolean) {
    if (session.current.selection?.id === id) send({ type: 'selection-focus', id, focused })
  }

  function clearDraftOutline() {
    if (session.current.draftOutline) changeMode('browse', false)
  }

  useLayoutEffect(() => {
    if (modeTransition.focus) frame.current?.focus()
  }, [modeTransition])

  function observe(data: unknown, review: Snapshot | undefined) {
    if (!review || session.current.phase.state !== 'ready') return
    const query = observationQuery(data, review.version, review.revision)
    if (!query) return
    const thread = review.threads.find(thread => thread.thread === query.thread)
    if (!thread) return
    const requests = observations.current
    const now = performance.now()
    for (const [id, expires] of requests) if (expires <= now) requests.delete(id)
    if (requests.size >= 32) return
    requests.set(query.request, now + 5000)
    send({ type: 'observe', target: thread.current_target, request: query.request })
  }

  function showPhase(next: Phase) {
    session.current.phase = next
    setPhase({ generation, phase: next })
  }

  function arm() {
    clearTimeout(timer.current)
    setHighlight(null)
    setSessionId(undefined)
    showPhase(initialPhase)
    timer.current = window.setTimeout(() => showPhase({ state: 'timeout' }), 5000)
  }

  function cancelMeasurement() {
    clearTimeout(measureTimer.current)
    clearTimeout(batchTimeout.current)
    measureTimer.current = undefined
    measureAgain.current = false
    measurement.current = null
  }

  function resetEvidence() {
    clearTimeout(revealTimer.current)
    observations.current.clear()
    cancelMeasurement()
    clearTimeout(modeTimer.current)
    session.current.modeRequest = undefined
    session.current.captureRequest = undefined
    session.current.selection = null
    session.current.draftOutline = undefined
    setModeTransition({ pending: false, focus: false })
    setAttachment('')
    setSelection(null)
    events.onReset()
  }

  function sendBatch(active: Measurement) {
    clearTimeout(batchTimeout.current)
    if (!active.remaining.length) {
      setGeometry({ key: active.key, results: active.results,
        outline: active.outlineInvalidated ? undefined : active.outline })
      measurement.current = null
      if (measureAgain.current) {
        measureAgain.current = false
        scheduleMeasurement(90)
      }
      return
    }

    active.request = requestId()
    const batch = active.remaining.slice(0, geometryBatchSize)
    // Reserve room for the bridge envelope and split long, escaped quotes.
    const entries = () => batch.map(({ target, sameRevision, outline }) => ({ target, sameRevision, outline }))
    while (batch.length > 1 && JSON.stringify(entries()).length > 30_000) batch.pop()
    active.batch = batch
    active.remaining = active.remaining.slice(batch.length)
    send({ type: 'measure', targets: entries(), request: active.request })
    batchTimeout.current = window.setTimeout(() => {
      if (measurement.current === active) sendBatch(active)
    }, 2000)
  }

  function scheduleMeasurement(delay: number) {
    if (measurement.current) {
      measureAgain.current = true
      return
    }
    if (!targets.length || measureTimer.current !== undefined) return
    measureTimer.current = window.setTimeout(() => {
      measureTimer.current = undefined
      if (!session.current.document || session.current.phase.state !== 'ready') return
      const active: Measurement = { key: geometryKey, remaining: targets, results: new Map(), batch: [], request: '' }
      measurement.current = active
      sendBatch(active)
    }, delay)
  }

  const beginMeasuring = useEffectEvent(() => {
    cancelMeasurement()
    if (!closed && phase.state === 'ready') scheduleMeasurement(0)
  })
  useLayoutEffect(() => {
    beginMeasuring()
  }, [closed, phase.state, geometryKey])

  function loaded() {
    if (!frame.current || closed) return
    const active: Session = { document: requestId(), phase: initialPhase, revealRequest: '' }
    session.current = active
    resetEvidence()
    arm()
    const channel = new MessageChannel()
    lifetime.current?.close()
    lifetime.current = channel.port1

    const departed = () => {
      if (session.current !== active || !active.document) return
      active.document = null
      active.revealRequest = ''
      resetEvidence()
      arm()
    }
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      if (event.data === 'departed') departed()
    }
    channel.port1.addEventListener('close', departed)
    frame.current.contentWindow?.postMessage(JSON.stringify({
      type: 'hello', generation, document: active.document, submissions: !!events.onSubmit,
      presentation: !!events.onNavigate, presentationActive: events.presentationActive, theme: 'v1',
    }), '*', [channel.port2])
  }

  const resetSession = useEffectEvent(() => {
    session.current = { document: null, phase: initialPhase, revealRequest: '' }
    resetEvidence()
    setHighlight(null)
    setSessionId(undefined)
    if (!closed && revision) arm()
  })
  useLayoutEffect(() => {
    resetSession()
    return () => {
      clearTimeout(timer.current)
      clearTimeout(revealTimer.current)
      clearTimeout(modeTimer.current)
      cancelMeasurement()
      session.current.document = null
      lifetime.current?.close()
    }
  }, [generation, closed])

  const receive = useEffectEvent((event: MessageEvent<unknown>) => {
    const active = session.current
    const msg = previewMessage(event, frame.current?.contentWindow ?? null, generation, active.document)
    if (!msg || !revision) return
    if (msg.type === 'submit') {
      // Capture this document's port. The WindowProxy survives navigation.
      const port = lifetime.current
      const opener = document.activeElement === frame.current ? frame.current : null
      let restore = false
      let queued = false
      const respond = (result: SubmissionResult) => {
        queued = result.status === 'queued'
        restore = queued || result.status === 'cancelled' || result.status === 'unknown'
        port?.postMessage({ type: 'submission-result', request: msg.request, result })
      }
      const finalFocus: SubmissionProposal['finalFocus'] = () => {
        if (!restore || !document.hasFocus() || !opener?.isConnected || opener !== frame.current ||
            session.current !== active || active.document !== msg.document || active.phase.state !== 'ready') return false
        if (queued) port?.postMessage({ type: 'submission-focus', request: msg.request })
        return opener
      }
      if (!events.onSubmit || active.phase.state !== 'ready' || closed || mode !== 'browse' ||
          active.modeRequest || !navigator.userActivation.isActive) respond({ status: 'unavailable' })
      else events.onSubmit({ form: msg.form, respond, finalFocus })
      return
    }
    if (active.phase.state === 'timeout' || active.phase.state === 'blocked') return

    if (msg.type === 'blocked') {
      clearTimeout(timer.current)
      resetEvidence()
      setHighlight(null)
      showPhase({ state: 'blocked', resource: msg.resource })
      return
    }
    if (active.phase.state === 'loading') {
      if (msg.type === 'ready') {
        clearTimeout(timer.current)
        active.theme = msg.theme
        setSessionId(msg.document)
        showPhase({ state: 'ready' })
        if (mode !== 'browse') applyMode(mode, false)
        if (events.presentationActive !== undefined) send({ type: 'presentation-active', active: events.presentationActive })
      }
      return
    }

    switch (msg.type) {
      case 'mode-applied': {
        const expected = active.modeRequest
        if (!expected || expected.request !== msg.request) break
        clearTimeout(modeTimer.current)
        active.modeRequest = undefined
        setModeTransition({ pending: false, focus: expected.focus })
        break
      }
      case 'browse':
        if (mode !== 'browse') {
          changeMode('browse')
          events.onBrowse()
        }
        break
      case 'escape':
        if (mode === 'browse' && document.activeElement === frame.current) events.onEscape?.()
        break
      case 'navigate':
        if (!closed && mode === 'browse' && !active.modeRequest && document.activeElement === frame.current &&
            navigator.userActivation.isActive) events.onNavigate?.(msg.destination)
        break
      case 'highlight': {
        if (mode === 'browse' && !active.revealRequest) break
        const boxes = 'boxes' in msg ? msg.boxes : msg.box ? [msg.box] : []
        setHighlight(boxes.length ? { boxes, hint: msg.hint, glide: 'animate' in msg && !active.modeRequest } : null)
        break
      }
      case 'draft-outline':
        if (msg.request === active.draftOutline) {
          setHighlight(msg.boxes.length ? { boxes: msg.boxes, hint: '', glide: false } : null)
        }
        break
      case 'selection':
        if (!active.modeRequest) {
          active.selection = msg.selection
          setSelection(msg.selection)
        }
        break
      case 'selection-captured': {
        const expected = active.captureRequest
        if (!expected || expected.request !== msg.request) break
        active.captureRequest = undefined
        if (expected.id === active.selection?.id && !active.modeRequest) events.onCapture(msg.target, msg.request)
        break
      }
      case 'pick':
        if (mode === 'element' && !active.modeRequest) events.onPick(msg.target)
        break
      case 'geometry-dirty':
        if (measurement.current) measurement.current.outlineInvalidated = true
        setGeometry(previous => previous?.outline ? { ...previous, outline: undefined } : previous)
        scheduleMeasurement(90)
        break
      case 'geometry': {
        const current = measurement.current
        if (!current || current.key !== geometryKey || current.request !== msg.request ||
            current.batch.length !== msg.results.length) break
        current.batch.forEach((entry, index) => {
          const result = msg.results[index]
          if (!result) return
          const { outline, ...pin } = result
          current.results.set(entry.thread, pin)
          if (entry.outline && !current.outlineInvalidated) current.outline = outline
        })
        sendBatch(current)
        break
      }
      case 'observation': {
        const expires = observations.current.get(msg.request)
        observations.current.delete(msg.request)
        if (expires && expires > performance.now()) {
          events.onObservation({ request: msg.request, revision, status: msg.status })
        }
        break
      }
      case 'attachment':
        if (msg.request === active.revealRequest) {
          clearTimeout(revealTimer.current)
          setAttachment(targetStates[msg.status])
        }
        break
    }
  })
  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => receive(event)
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  useLayoutEffect(() => {
    const active = session.current
    const port = lifetime.current
    if (closed || active.phase.state !== 'ready' || !active.document || active.theme !== 'v1' || !port) return
    const root = document.documentElement
    let previous = ''
    const update = () => {
      if (session.current !== active || !active.document || active.phase.state !== 'ready') return
      const colors = readPreviewTheme(root)
      if (!colors) return
      const key = JSON.stringify(colors)
      if (key === previous) return
      previous = key
      // The lifetime port belongs to one document, even when its WindowProxy survives navigation.
      port.postMessage({ type: 'theme', version: 'v1', colors })
    }
    const observer = new MutationObserver(update)
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme', 'style'] })
    update()
    return () => observer.disconnect()
  }, [closed, generation, phase.state, sessionId])

  const updatePresentationActive = useEffectEvent(() => {
    if (events.presentationActive !== undefined && session.current.document) {
      send({ type: 'presentation-active', active: events.presentationActive })
    }
  })
  useLayoutEffect(() => { updatePresentationActive() }, [events.presentationActive])

  function reveal(target: Target, boundaries: RevealBoundary[], sameRevision: boolean, scrollOnly: boolean) {
    clearTimeout(revealTimer.current)
    const request = requestId()
    const active = session.current
    active.revealRequest = request
    if (active.draftOutline) {
      active.draftOutline = undefined
      setHighlight(null)
    }
    if (phase.state !== 'ready' || closed) {
      setAttachment('Target unavailable')
      return
    }
    setAttachment('Locating target…')
    revealTimer.current = window.setTimeout(() => {
      if (session.current.revealRequest === request) setAttachment('Target unavailable')
    }, 5000)
    send({ type: 'reveal', target, request, boundaries, sameRevision, scrollOnly })
  }

  function reloadPreview() {
    setClosed(false)
    setReload(value => value + 1)
  }

  const currentGeometry = !closed && phase.state === 'ready' && geometry?.key === geometryKey ? geometry : undefined
  return {
    attachment, attachmentOutline: currentGeometry?.outline, captureSelection, changeMode, clearDraftOutline,
    closed, close: () => setClosed(true),
    frame, generation, highlight, geometry: currentGeometry?.results ?? noGeometry,
    loaded, mode, modePending: modeTransition.pending, observe, phase, reload: reloadPreview, reveal, selection, sessionId,
    setSelectionFocus,
  }
}

export type PreviewBridge = ReturnType<typeof usePreviewBridge>

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Maximize, Minimize, RotateCcw, X } from 'lucide-react'
import type { Session } from '../access/hosted-api'
import { useHostedPreview } from '../access/use-hosted-preview'
import { usePreviewBridge } from '../preview/use-preview-bridge'
import { useGuestPreview } from '../review/guest-access'
import type { BoardReviewSync } from '../review/board-review-sync'
import { useReview } from '../review/use-review'
import type { Snapshot } from '../review/use-review'
import { buttonClass } from '../ui/review-controls'
import { worldBounds } from './geometry'
import type { Board, CanvasObject } from './model'
import { boardReviewHeaders, shared } from './share'
import './presentation.css'

export function presentationGraph(objects: CanvasObject[]) {
  const byId = new Map(objects.map(object => [object.id, object]))
  const screens = objects.filter(object => object.kind === 'artifact').sort((left, right) => {
    const a = worldBounds(left, byId)
    const b = worldBounds(right, byId)
    return a.y - b.y || a.x - b.x || left.id.localeCompare(right.id)
  })
  const outgoing = new Map(screens.map(screen => [screen.id, new Set<string>()]))
  const incoming = new Set<string>()
  for (const edge of objects) {
    if ((edge.kind !== 'arrow' && edge.kind !== 'connection') || edge.anchor || !edge.from || !edge.to ||
        !outgoing.has(edge.to)) continue
    const from = outgoing.get(edge.from)
    if (!from) continue
    from.add(edge.to)
    incoming.add(edge.to)
  }
  const hasNext = (screen: CanvasObject) => outgoing.get(screen.id)!.size > 0
  const start = screens.find(screen => hasNext(screen) && !incoming.has(screen.id)) ?? screens.find(hasNext) ?? screens[0]
  return { screens, outgoing, start: start?.id }
}

function linearPath(start: string, outgoing: Map<string, Set<string>>) {
  const path: string[] = []
  let current: string | undefined = start
  while (current) {
    if (path.includes(current)) return
    path.push(current)
    const next = outgoing.get(current)
    if (next && next.size > 1) return
    current = next?.values().next().value
  }
  return path
}

function PlayerPreview({ object, boardId, reads, session, active, size, onNavigate, onExit, onSnapshot }: {
  object: CanvasObject, boardId: string, reads: BoardReviewSync<Snapshot>, session?: Session, active: boolean,
  size: { width: number, height: number }, onNavigate: (destination: string) => void, onExit: () => void,
  onSnapshot: (id: string, snapshot?: Snapshot) => void,
}) {
  const headers = useCallback(() => boardReviewHeaders(object.review ?? ''), [object.review])
  const state = useReview(() => {}, session, {
    id: boardId, review: object.review ?? '', readKey: object.review ?? '', reads, headers, shared,
    priority: active ? 'active' : 'offscreen', active, capture: false,
  })
  const { review, access, connection, refresh } = state
  const reportSnapshot = useEffectEvent(() => onSnapshot(object.id, access || connection ? undefined : review))
  useEffect(() => { reportSnapshot() }, [review, access, connection])
  const available = review?.source_status === 'available' && !access
  const bridge = usePreviewBridge(available ? review?.revision : undefined, [], {
    onReset: () => {}, onBrowse: () => {}, onPick: () => {}, onCapture: () => {}, onObservation: () => {},
    presentationActive: active,
    onNavigate: destination => { if (active && available && !connection) onNavigate(destination) },
    onEscape: () => { if (active) onExit() },
  })
  const path = available && !bridge.closed ? review?.preview : undefined
  const guestSrc = useGuestPreview(path, bridge.generation)
  const hostedSrc = useHostedPreview(review?.review, session, review?.revision, path, bridge.generation, refresh)
  const src = session ? hostedSrc : guestSrc
  const unavailable = !!access || !!connection || (!!review && !available) ||
    bridge.phase.state === 'blocked' || bridge.phase.state === 'timeout'
  const title = review?.title || object.text || 'HTML preview'
  const width = Math.max(1, object.w)
  const height = Math.max(1, object.h)
  const scale = Math.max(0, Math.min(size.width / width, size.height / height))
  return <div className="presentation-screen" data-presentation-screen={object.id} hidden={!active} inert={!active}
    style={{ width: width * scale, height: height * scale }}>
    <div className="presentation-viewport" style={{ width, height, transform: `scale(${scale})` }}>
      {src && <iframe key={bridge.generation} ref={bridge.frame} onLoad={bridge.loaded} title={title}
        inert={!active || unavailable || bridge.phase.state !== 'ready'} sandbox="allow-scripts" referrerPolicy="no-referrer"
        src={src + (src.includes('?') ? '&' : '?') + 'generation=' + bridge.generation} />}
    </div>
    {(unavailable || bridge.phase.state !== 'ready') && <div className="presentation-preview-status" role="status">
      <span>{unavailable ? 'Preview unavailable' : 'Loading preview…'}</span>
      {unavailable && <button className={buttonClass} type="button" onClick={() => {
        void refresh().catch(() => {})
        bridge.reload()
      }}>Retry preview</button>}
    </div>}
  </div>
}

type Playback = { start: string, history: string[], visited: Set<string>, generation: number }

export function Presentation({ board, initial, reads, snapshots, session, onExit, onSnapshot }: {
  board: Board, initial: string, reads: BoardReviewSync<Snapshot>, snapshots: Record<string, Snapshot>,
  session?: Session, onExit: () => void,
  onSnapshot: (id: string, snapshot?: Snapshot) => void,
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const exitButton = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLDivElement>(null)
  const chooseNext = useRef<HTMLSelectElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const ownsFullscreen = useRef(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [playback, setPlayback] = useState<Playback>(() => ({ start: initial, history: [initial], visited: new Set([initial]), generation: 0 }))
  const { screens, outgoing, start } = presentationGraph(board.objects)
  const first = outgoing.has(playback.start) ? playback.start : start
  const history = playback.history.filter(id => outgoing.has(id))
  const current = history.at(-1) ?? first
  const destinations = current ? outgoing.get(current) : undefined
  const nextScreens = screens.filter(screen => destinations && destinations.has(screen.id))
  const linear = first && linearPath(first, outgoing)
  const position = linear && history.every((id, index) => linear[index] === id) ? linear.indexOf(current ?? '') + 1 : 0
  const currentScreen = screens.find(screen => screen.id === current)
  const title = (screen: CanvasObject) => snapshots[screen.id]?.title || screen.text || screen.id
  const option = (screen: CanvasObject) => screens.some(other => other.id !== screen.id && title(other) === title(screen))
    ? `${title(screen)} (${screen.id})` : title(screen)

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    exitButton.current?.focus({ preventScroll: true })
    const updateFullscreen = () => setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', updateFullscreen)
    updateFullscreen()
    const viewport = stage.current!
    const resize = new ResizeObserver(() => setSize({ width: viewport.clientWidth, height: viewport.clientHeight }))
    resize.observe(viewport)
    return () => {
      resize.disconnect()
      document.removeEventListener('fullscreenchange', updateFullscreen)
      element.close()
      if (ownsFullscreen.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])

  const exitEmpty = useEffectEvent(onExit)
  useLayoutEffect(() => {
    if (!current) exitEmpty()
    else {
      const focused = document.activeElement
      if (!dialog.current?.contains(focused) || focused?.matches(':disabled, iframe')) heading.current?.focus({ preventScroll: true })
    }
  }, [current])

  useLayoutEffect(() => {
    if (!first || !current) return
    const visited = new Set([...playback.visited].filter(id => outgoing.has(id)))
    const pruned = history.length !== playback.history.length || visited.size !== playback.visited.size || first !== playback.start
    if (pruned) setPlayback({ ...playback, start: first, history: history.length ? history : [current],
      visited: visited.add(current) })
  }, [board.objects, playback])

  function visit(id: string, from?: string) {
    if (!outgoing.has(id)) return
    setPlayback(previous => {
      const validHistory = previous.history.filter(id => outgoing.has(id))
      const source = validHistory.at(-1) ?? first
      if (from === undefined ? id === source : source !== from) return previous
      return { ...previous, history: [...(validHistory.length ? validHistory : source ? [source] : []), id],
        visited: new Set([...previous.visited, ...(source ? [source] : []), id]) }
    })
  }

  function back() {
    if (history.length < 2) return
    setPlayback(previous => ({ ...previous, history: previous.history.filter(id => outgoing.has(id)).slice(0, -1) }))
  }

  function next() {
    if (nextScreens.length === 1) visit(nextScreens[0]!.id, current)
    else if (nextScreens.length > 1) chooseNext.current?.focus()
  }

  function navigate(from: string, destination: string) {
    if (current !== from) return
    if (destination === 'next') {
      if (nextScreens.length === 1) visit(nextScreens[0]!.id, from)
    } else {
      const id = destination.startsWith('id:') ? destination.slice(3) : destination
      if (destinations?.has(id)) visit(id, from)
    }
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else {
        await document.documentElement.requestFullscreen()
        ownsFullscreen.current = true
        if (!dialog.current?.isConnected && document.fullscreenElement) await document.exitFullscreen()
      }
    } catch { /* The modal already fills the available viewport. */ }
  }

  return <dialog ref={dialog} className="canvas-presentation" aria-label="Canvas presentation" onCancel={event => {
    event.preventDefault()
    onExit()
  }} onKeyDown={event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        event.nativeEvent.isComposing || event.target instanceof Element && event.target.closest('select,input,textarea,[contenteditable]')) return
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault()
      back()
    } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault()
      next()
    }
  }}>
    <header className="presentation-header">
      <button ref={exitButton} className={buttonClass} onClick={onExit} type="button" aria-label="Exit presentation" title="Exit presentation (Esc)">
        <X aria-hidden="true" /><span>Exit</span>
      </button>
      <div ref={heading} tabIndex={-1} className="presentation-title" aria-live="polite"><strong>{currentScreen && title(currentScreen)}</strong>
        <span>{board.title}</span></div>
      <select className="presentation-picker" aria-label="Choose screen" value={current ?? ''} onChange={event => visit(event.target.value)}>
        {screens.map(screen => <option key={screen.id} value={screen.id}>{option(screen)}</option>)}
      </select>
      {document.fullscreenEnabled && <button className={buttonClass} type="button" aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
        title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'} onClick={() => void toggleFullscreen()}>
        {fullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
      </button>}
    </header>
    <div className="presentation-stage"><div ref={stage} className="presentation-fit">
      {screens.filter(screen => screen.id === current || playback.visited.has(screen.id)).map(screen =>
        <PlayerPreview key={JSON.stringify([playback.generation, screen.id, screen.review])} object={screen}
          boardId={board.id} reads={reads} session={session} active={screen.id === current} size={size}
          onNavigate={destination => navigate(screen.id, destination)} onExit={onExit} onSnapshot={onSnapshot} />)}
    </div></div>
    <footer className="presentation-footer">
      <button className={buttonClass} type="button" onClick={() => {
        if (first) setPlayback(previous => ({ start: first, history: [first], visited: new Set([first]), generation: previous.generation + 1 }))
      }} aria-label="Restart presentation" title="Restart presentation"><RotateCcw aria-hidden="true" /><span>Restart</span></button>
      <div className="presentation-navigation" role="group" aria-label="Presentation navigation">
        <button type="button" className={buttonClass} disabled={history.length < 2} onClick={back} title="Back (Left arrow or Page Up)">
          <ChevronLeft aria-hidden="true" />Back</button>
        <span className="presentation-position" role="status">{position && linear ? <span>{position} / {linear.length}</span> : null}
          {!nextScreens.length && <span>End of flow</span>}</span>
        {nextScreens.length > 1 ? <select ref={chooseNext} className="presentation-picker" aria-label="Choose next screen" value=""
          onChange={event => visit(event.target.value, current)}>
          <option value="" disabled>Choose next…</option>
          {nextScreens.map(screen => <option key={screen.id} value={screen.id}>{option(screen)}</option>)}
        </select> : <button type="button" className={buttonClass + ' review-button-primary'} disabled={!nextScreens.length} onClick={next}
          title="Next (Right arrow or Page Down)">Next<ChevronRight aria-hidden="true" /></button>}
      </div>
    </footer>
  </dialog>
}

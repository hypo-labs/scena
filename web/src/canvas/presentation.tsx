import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Menu } from '@base-ui/react/menu'
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Ellipsis, Maximize, Minimize, RotateCcw, X } from 'lucide-react'
import type { Session } from '../access/hosted-api'
import { useHostedPreview } from '../access/use-hosted-preview'
import { usePreviewBridge } from '../preview/use-preview-bridge'
import { useGuestPreview } from '../review/guest-access'
import type { BoardReviewSync } from '../review/board-review-sync'
import { useReview } from '../review/use-review'
import type { Snapshot } from '../review/use-review'
import { buttonClass } from '../ui/review-controls'
import { menuItem, menuPopup } from '../ui/menu'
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

export function PlayerPreview({ object, boardId, reads, session, active, size, onNavigate, onExit, onSnapshot, thumbnail }: {
  object: CanvasObject, boardId: string, reads: BoardReviewSync<Snapshot>, session?: Session, active: boolean,
  size: { width: number, height: number }, onNavigate: (destination: string) => void, onExit: () => void,
  onSnapshot: (id: string, snapshot?: Snapshot) => void, thumbnail?: boolean,
}) {
  const headers = useCallback(() => boardReviewHeaders(boardId, object.review ?? ''), [boardId, object.review])
  const state = useReview(() => {}, session, {
    id: boardId, review: object.review ?? '', readKey: object.review ?? '', reads, headers, shared,
    priority: active ? thumbnail ? 'visible' : 'active' : 'offscreen', active, capture: false,
  })
  const { review, access, connection, refresh } = state
  const reportSnapshot = useEffectEvent(() => onSnapshot(object.id, access || connection ? undefined : review))
  useEffect(() => { reportSnapshot() }, [review, access, connection])
  const available = review?.source_status === 'available' && !access
  const bridge = usePreviewBridge(available ? review?.revision : undefined, [], {
    onReset: () => {}, onBrowse: () => {}, onPick: () => {}, onCapture: () => {}, onObservation: () => {},
    presentationActive: active && !thumbnail,
    onNavigate: destination => { if (!thumbnail && active && available && !connection) onNavigate(destination) },
    onEscape: () => { if (active && !thumbnail) onExit() },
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
  return <div className="presentation-screen" data-presentation-screen={object.id} hidden={!active} inert={!active || thumbnail}
    style={{ width: width * scale, height: height * scale }}>
    <div className="presentation-viewport" style={{ width, height, transform: `scale(${scale})` }}>
      {src && <iframe key={bridge.generation} ref={bridge.frame} onLoad={bridge.loaded} title={title}
        inert={!active || thumbnail || unavailable || bridge.phase.state !== 'ready'} sandbox="allow-scripts" referrerPolicy="no-referrer"
        src={src + (src.includes('?') ? '&' : '?') + 'generation=' + bridge.generation} />}
    </div>
    {(unavailable || bridge.phase.state !== 'ready') && <div className="presentation-preview-status" role="status">
      <span>{unavailable ? 'Preview unavailable' : 'Loading preview…'}</span>
      {unavailable && !thumbnail && <button className={buttonClass} type="button" onClick={() => {
        void refresh().catch(() => {})
        bridge.reload()
      }}>Retry preview</button>}
    </div>}
  </div>
}

type Playback = { start: string, history: string[], visited: Set<string>, generation: number }
type OpenMenu = 'screens' | 'next' | 'more'

function PresentationPopup({ container, children, finalFocus }: {
  container: RefObject<HTMLDialogElement | null>, children: ReactNode, finalFocus?: Menu.Popup.Props['finalFocus'],
}) {
  return <Menu.Portal container={container}>
    <Menu.Positioner side="top" sideOffset={8} align="center" className="presentation-menu-positioner">
      <Menu.Popup className={menuPopup + ' presentation-menu'} finalFocus={finalFocus}>{children}</Menu.Popup>
    </Menu.Positioner>
  </Menu.Portal>
}

export function Presentation({ board, initial, reads, snapshots, session, onExit, onSnapshot }: {
  board: Board, initial: string, reads: BoardReviewSync<Snapshot>, snapshots: Record<string, Snapshot>,
  session?: Session, onExit: () => void,
  onSnapshot: (id: string, snapshot?: Snapshot) => void,
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const exitButton = useRef<HTMLButtonElement>(null)
  const screensButton = useRef<HTMLButtonElement>(null)
  const nextButton = useRef<HTMLButtonElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const revealButton = useRef<HTMLButtonElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const ownsFullscreen = useRef(false)
  const restoreControlsFocus = useRef(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [controlsHidden, setControlsHidden] = useState(false)
  const [openMenu, setOpenMenu] = useState<OpenMenu>()
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [playback, setPlayback] = useState<Playback>(() => ({ start: initial, history: [initial], visited: new Set([initial]), generation: 0 }))
  const { screens, outgoing, start } = presentationGraph(board.objects)
  const first = outgoing.has(playback.start) ? playback.start : start
  const history = playback.history.filter(id => outgoing.has(id))
  const current = history.at(-1) ?? first
  const destinations = current ? outgoing.get(current) : undefined
  const nextScreens = screens.filter(screen => destinations && destinations.has(screen.id))
  const linear = first ? linearPath(first, outgoing) : undefined
  const position = linear && history.every((id, index) => linear[index] === id) ? linear.indexOf(current ?? '') + 1 : 0
  const currentScreen = screens.find(screen => screen.id === current)
  const title = (screen: CanvasObject) => snapshots[screen.id]?.title || screen.text || 'Artifact'
  const placementsByTitle = new Map<string, CanvasObject[]>()
  for (const screen of screens) {
    const name = title(screen)
    const matches = placementsByTitle.get(name)
    if (matches) matches.push(screen)
    else placementsByTitle.set(name, [screen])
  }
  const placement = (screen: CanvasObject) => {
    const matches = placementsByTitle.get(title(screen))
    return matches && matches.length > 1 ? `Placement ${matches.indexOf(screen) + 1}` : undefined
  }
  const currentTitle = currentScreen ? title(currentScreen) : ''
  const currentPlacement = currentScreen && placement(currentScreen)
  const route = position && linear ? `${position} / ${linear.length}` : undefined
  const routeLabel = position && linear ? `Screen ${position} of ${linear.length} in this route` : undefined
  const end = !nextScreens.length
  const wide = size.width >= 480
  const order = new Map(linear?.map((id, index) => [id, index]))
  const menuScreens = linear ? [...screens].sort((a, b) => (order.get(a.id) ?? linear.length) - (order.get(b.id) ?? linear.length)) : screens

  function changeMenu(menu: OpenMenu, open: boolean) {
    setOpenMenu(previous => open ? menu : previous === menu ? undefined : previous)
  }

  function toggleControls(hidden: boolean) {
    setOpenMenu(undefined)
    if (controlsHidden === hidden) return
    restoreControlsFocus.current = true
    setControlsHidden(hidden)
  }

  const fullscreenChanged = useEffectEvent(() => {
    const active = !!document.fullscreenElement
    setFullscreen(active)
    if (!active && ownsFullscreen.current) {
      ownsFullscreen.current = false
      toggleControls(false)
    }
  })

  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    exitButton.current?.focus({ preventScroll: true })
    const updateFullscreen = () => fullscreenChanged()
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

  useLayoutEffect(() => {
    if (!restoreControlsFocus.current) return
    restoreControlsFocus.current = false
    ;(controlsHidden ? revealButton.current : moreButton.current)?.focus({ preventScroll: true })
  }, [controlsHidden])

  const exitEmpty = useEffectEvent(onExit)
  useLayoutEffect(() => {
    if (!current) exitEmpty()
    else {
      const focused = document.activeElement
      if (!dialog.current?.contains(focused) || focused?.matches(':disabled, iframe')) {
        ;(controlsHidden ? revealButton.current : screensButton.current)?.focus({ preventScroll: true })
      }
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
    else if (nextScreens.length > 1) {
      setControlsHidden(false)
      setOpenMenu('next')
    }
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
    if (document.fullscreenElement) {
      try { await document.exitFullscreen() } catch { /* Controls remain available in fullscreen. */ }
      return
    }
    toggleControls(true)
    try {
      await document.documentElement.requestFullscreen()
      ownsFullscreen.current = true
      if (!dialog.current?.isConnected && document.fullscreenElement) await document.exitFullscreen()
    } catch { /* The modal already fills the available viewport. */ }
  }

  function restart() {
    if (first) setPlayback(previous => ({ start: first, history: [first], visited: new Set([first]), generation: previous.generation + 1 }))
  }

  function dismiss() {
    if (openMenu) setOpenMenu(undefined)
    else if (fullscreen && ownsFullscreen.current) {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      toggleControls(false)
    } else onExit()
  }

  const fullscreenLabel = fullscreen ? 'Exit fullscreen' : 'Fullscreen'
  const FullscreenIcon = fullscreen ? Minimize : Maximize
  const label = [currentTitle, currentPlacement, routeLabel, end ? 'End of flow' : undefined].filter(Boolean).join(', ')

  return <dialog ref={dialog} className="canvas-presentation" data-controls-hidden={controlsHidden || undefined} aria-label="Canvas presentation" onCancel={event => {
    event.preventDefault()
    dismiss()
  }} onKeyDown={event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ||
        event.nativeEvent.isComposing || openMenu || event.target instanceof Element && event.target.closest('[role="menu"],select,input,textarea,[contenteditable]')) return
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
      event.preventDefault()
      back()
    } else if (event.key === 'ArrowRight' || event.key === 'PageDown') {
      event.preventDefault()
      next()
    } else if (event.key.toLowerCase() === 'h' && !event.repeat) {
      event.preventDefault()
      toggleControls(!controlsHidden)
    }
  }}>
    <div className="sr-only" role="status">{label}</div>
    <div className="presentation-stage"><div ref={stage} className="presentation-fit">
      {screens.filter(screen => screen.id === current || playback.visited.has(screen.id)).map(screen =>
        <PlayerPreview key={JSON.stringify([playback.generation, screen.id, screen.review])} object={screen}
          boardId={board.id} reads={reads} session={session} active={screen.id === current} size={size}
          onNavigate={destination => navigate(screen.id, destination)} onExit={dismiss} onSnapshot={onSnapshot} />)}
    </div></div>
    {controlsHidden ? <button ref={revealButton} className={buttonClass + ' presentation-reveal'} type="button"
      aria-label="Show presentation controls" title="Show controls (H)" onClick={() => toggleControls(false)}>
      <span><ChevronUp aria-hidden="true" /></span>
    </button> : <footer className="presentation-footer">
      <nav className="presentation-dock" aria-label="Presentation controls">
        <button ref={exitButton} className={buttonClass + ' presentation-exit'} onClick={onExit} type="button"
          aria-label="Exit presentation" title="Exit presentation (Esc)"><X aria-hidden="true" /><span>Exit</span></button>
        <span className="presentation-divider" aria-hidden="true" />
        <button type="button" className={buttonClass} disabled={history.length < 2} onClick={back}
          aria-label="Back" title="Back (Left arrow or Page Up)"><ChevronLeft aria-hidden="true" /></button>
        <Menu.Root modal={false} open={openMenu === 'screens'} onOpenChange={open => changeMenu('screens', open)}>
          <Menu.Trigger ref={screensButton} className={buttonClass + ' presentation-picker-trigger'} aria-label={'Choose screen, ' + label}
            title={'Choose screen · ' + currentTitle}>
            <span className="presentation-picker-text"><strong>{currentTitle}</strong>
              <span>{[currentPlacement, route, end ? 'End of flow' : undefined].filter(Boolean).join(' · ')}</span></span>
            <ChevronDown aria-hidden="true" />
          </Menu.Trigger>
          <PresentationPopup container={dialog}>
            <div className="presentation-menu-label">{board.title}</div>
            <Menu.RadioGroup aria-label="Screens" value={current} onValueChange={id => visit(id)}>
              {menuScreens.map(screen => <Menu.RadioItem key={screen.id} value={screen.id} closeOnClick
                className={menuItem + ' presentation-menu-screen'}>
                <span><strong>{title(screen)}</strong>{placement(screen) && <small>{placement(screen)}</small>}</span>
                <Menu.RadioItemIndicator><Check aria-hidden="true" /></Menu.RadioItemIndicator>
              </Menu.RadioItem>)}
            </Menu.RadioGroup>
          </PresentationPopup>
        </Menu.Root>
        {nextScreens.length > 1 ? <Menu.Root modal={false} open={openMenu === 'next'} onOpenChange={open => changeMenu('next', open)}>
          <Menu.Trigger ref={nextButton} className={buttonClass + ' presentation-branch'} aria-label="Next" title="Choose next screen (Right arrow or Page Down)">
            <ChevronRight aria-hidden="true" /><ChevronDown aria-hidden="true" />
          </Menu.Trigger>
          <PresentationPopup container={dialog} finalFocus={() => nextButton.current?.disabled ? screensButton.current : nextButton.current ?? screensButton.current}>
            <div className="presentation-menu-label">Choose next screen</div>
            {nextScreens.map(screen => <Menu.Item key={screen.id} className={menuItem + ' presentation-menu-screen'}
              onClick={() => visit(screen.id, current)}><span><strong>{title(screen)}</strong>
                {placement(screen) && <small>{placement(screen)}</small>}</span></Menu.Item>)}
          </PresentationPopup>
        </Menu.Root> : <button ref={nextButton} type="button" className={buttonClass} disabled={end} onClick={next}
          aria-label="Next" title="Next (Right arrow or Page Down)"><ChevronRight aria-hidden="true" /></button>}
        <span className="presentation-divider" aria-hidden="true" />
        {wide && document.fullscreenEnabled && <button className={buttonClass} type="button" aria-label={fullscreenLabel}
          title={fullscreenLabel} onClick={() => void toggleFullscreen()}><FullscreenIcon aria-hidden="true" /></button>}
        <Menu.Root modal={false} open={openMenu === 'more'} onOpenChange={open => changeMenu('more', open)}>
          <Menu.Trigger ref={moreButton} className={buttonClass} aria-label="Presentation options" title="Presentation options">
            <Ellipsis aria-hidden="true" />
          </Menu.Trigger>
          <PresentationPopup container={dialog} finalFocus={() => controlsHidden ? revealButton.current : moreButton.current}>
            <Menu.Item className={menuItem + ' presentation-menu-action'} onClick={restart}>
              <RotateCcw aria-hidden="true" />Restart presentation
            </Menu.Item>
            {!wide && document.fullscreenEnabled && <Menu.Item className={menuItem + ' presentation-menu-action'} onClick={() => void toggleFullscreen()}>
              <FullscreenIcon aria-hidden="true" />{fullscreenLabel}
            </Menu.Item>}
            <Menu.Item className={menuItem + ' presentation-menu-action'} onClick={() => toggleControls(true)}>
              <ChevronDown aria-hidden="true" />Hide controls<span className="presentation-shortcut">H</span>
            </Menu.Item>
          </PresentationPopup>
        </Menu.Root>
      </nav>
    </footer>}
  </dialog>
}

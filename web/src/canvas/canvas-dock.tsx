import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, PanelBottom, PanelLeft, PanelRight } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { buttonClass } from '../ui/review-controls'
import type { Tool } from './tools'

type Position = 'bottom' | 'left' | 'right'
const preference = 'scena.canvas.dock'
const tablet = '(any-pointer: coarse) and (min-width: 600px) and (min-height: 480px)'

export function useDockPosition() {
  const [position, setPosition] = useState<Position>(() => {
    try {
      const saved = localStorage.getItem(preference)
      if (saved === 'left' || saved === 'right') return saved
    } catch { /* Storage can be disabled. */ }
    return 'bottom'
  })
  const [wide, setWide] = useState(() => matchMedia(tablet).matches)
  useLayoutEffect(() => {
    const query = matchMedia(tablet)
    const update = () => setWide(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])

  const Icon = position === 'bottom' ? PanelBottom : position === 'left' ? PanelLeft : PanelRight
  return {
    position: wide ? position : 'bottom' as const,
    control: wide && <label className="canvas-dock-position" title="Toolbar position">
      <Icon aria-hidden="true" />
      <select aria-label="Toolbar position" value={position} onChange={event => {
        const next = event.target.value as Position
        setPosition(next)
        try { localStorage.setItem(preference, next) } catch { /* Keep the session choice. */ }
      }}>
        <option value="bottom">Bottom</option>
        <option value="left">Left</option>
        <option value="right">Right</option>
      </select>
    </label>,
  }
}

export function CanvasDock({ tool, shortcut, position, children }: {
  tool: Tool, shortcut: number, position: Position, children: ReactNode
}) {
  const dock = useRef<HTMLElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const vertical = position !== 'bottom'
  const [edges, setEdges] = useState({ overflow: false, before: false, after: false })

  function updateEdges() {
    const nav = dock.current
    const viewport = track.current
    if (!nav || !viewport) return
    const length = vertical ? viewport.scrollHeight : viewport.scrollWidth
    const offset = vertical ? viewport.scrollTop : viewport.scrollLeft
    const overflow = length > (vertical ? nav.clientHeight : nav.clientWidth)
    const before = offset > 1
    const after = offset + (vertical ? viewport.clientHeight : viewport.clientWidth) < length - 1
    setEdges(current => current.overflow === overflow && current.before === before && current.after === after
      ? current : { overflow, before, after })
  }

  function reveal(button: HTMLElement) {
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      updateEdges()
      const active = track.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
      if (active) reveal(active)
    })
    for (const element of [dock.current, track.current, strip.current]) {
      if (element) observer.observe(element)
    }
    updateEdges()
    return () => observer.disconnect()
  }, [vertical])

  useLayoutEffect(() => {
    const active = track.current?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (active) reveal(active)
  }, [tool, shortcut, edges.overflow, position])

  function edge(forward: boolean) {
    if (!edges.overflow) return null
    const direction = vertical ? forward ? 'down' : 'up' : forward ? 'right' : 'left'
    const Icon = vertical ? forward ? ChevronDown : ChevronUp : forward ? ChevronRight : ChevronLeft
    const enabled = forward ? edges.after : edges.before
    const label = 'Scroll canvas tools ' + direction
    return <button type="button" className={buttonClass + ' canvas-dock-edge'} aria-label={label}
      title={label} aria-disabled={!enabled} tabIndex={enabled ? 0 : -1} onClick={() => {
        const viewport = track.current
        if (!enabled || !viewport) return
        const fraction = forward ? .8 : -.8
        viewport.scrollBy(vertical ? { top: fraction * viewport.clientHeight } : { left: fraction * viewport.clientWidth })
      }}>
      <Icon aria-hidden="true" />
    </button>
  }

  return <nav ref={dock} className="canvas-dock" data-position={position} aria-label="Canvas tools">
    {edge(false)}
    <div ref={track} className="canvas-dock-track" onScroll={updateEdges} onFocus={event => {
      if (event.target instanceof HTMLElement && event.target !== event.currentTarget) reveal(event.target)
    }}>
      <div ref={strip} className="canvas-dock-strip">{children}</div>
    </div>
    {edge(true)}
  </nav>
}

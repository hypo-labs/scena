import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { buttonClass } from '../ui/review-controls'
import type { Tool } from './tools'

function reveal(track: HTMLDivElement, button: HTMLElement) {
  const viewport = track.getBoundingClientRect()
  const bounds = button.getBoundingClientRect()
  const left = bounds.left - viewport.left - 4
  const right = bounds.right - viewport.right + 4
  if (left < 0 || right > 0) track.scrollBy({ left: left < 0 ? left : right })
}

export function CanvasDock({ tool, shortcut, children }: { tool: Tool, shortcut: number, children: ReactNode }) {
  const dock = useRef<HTMLElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ overflow: false, left: false, right: false })

  function updateEdges() {
    const nav = dock.current
    const viewport = track.current
    if (!nav || !viewport) return
    const overflow = viewport.scrollWidth > nav.clientWidth
    const left = viewport.scrollLeft > 1
    const right = viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - 1
    setEdges(current => current.overflow === overflow && current.left === left && current.right === right
      ? current : { overflow, left, right })
  }

  useLayoutEffect(() => {
    const observer = new ResizeObserver(updateEdges)
    for (const element of [dock.current, track.current, strip.current]) {
      if (element) observer.observe(element)
    }
    updateEdges()
    return () => observer.disconnect()
  }, [])

  useLayoutEffect(() => {
    const viewport = track.current
    const active = viewport?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (viewport && active) reveal(viewport, active)
  }, [tool, shortcut, edges.overflow])

  function advance(direction: -1 | 1) {
    const viewport = track.current
    if (viewport) viewport.scrollBy({ left: direction * viewport.clientWidth * .8 })
  }

  return <nav ref={dock} className="canvas-dock" aria-label="Canvas tools">
    {edges.overflow && <button type="button" className={buttonClass + ' canvas-dock-edge'}
      aria-label="Scroll canvas tools left" title="Scroll canvas tools left" aria-disabled={!edges.left}
      tabIndex={edges.left ? 0 : -1} onClick={() => { if (edges.left) advance(-1) }}>
      <ChevronLeft aria-hidden="true" />
    </button>}
    <div ref={track} className="canvas-dock-track" onScroll={updateEdges} onFocus={event => {
      if (event.target instanceof HTMLElement && event.target !== event.currentTarget) reveal(event.currentTarget, event.target)
    }}>
      <div ref={strip} className="canvas-dock-strip">{children}</div>
    </div>
    {edges.overflow && <button type="button" className={buttonClass + ' canvas-dock-edge'}
      aria-label="Scroll canvas tools right" title="Scroll canvas tools right" aria-disabled={!edges.right}
      tabIndex={edges.right ? 0 : -1} onClick={() => { if (edges.right) advance(1) }}>
      <ChevronRight aria-hidden="true" />
    </button>}
  </nav>
}

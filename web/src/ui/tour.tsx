import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import darkSymbol from '../assets/scena-symbol-dark.svg?no-inline'
import lightSymbol from '../assets/scena-symbol-light.svg?no-inline'
import { profileTour, rememberTour } from '../local-preferences'
import { Button } from './controls'
import { useReviewTheme } from './review-theme'

type Surface = 'review' | 'canvas'
type Phase = 'invite' | 'active' | 'off'
const visited = new Set<string>()

function initialPhase(key: string, surface: Surface): Phase {
  const seen = profileTour(surface)
  if (seen !== undefined) return seen ? 'off' : 'invite'
  if (visited.has(key)) return 'off'
  try { if (localStorage.getItem(key)) return 'off' } catch { /* Storage is optional. */ }
  return 'invite'
}

export function useTour(surface: Surface, user?: string) {
  const key = 'scena/tour/v1/' + surface + '/' + (user ? 'user/' + user : 'browser')
  const [state, setState] = useState(() => ({ key, phase: initialPhase(key, surface) }))
  if (state.key !== key) setState({ key, phase: initialPhase(key, surface) })
  return {
    surface, key, phase: state.phase,
    start: () => setState({ key, phase: 'active' }),
    exit: () => setState({ key, phase: 'off' }),
  }
}

export type TourStep = {
  index: number
  target?: string
  title: string
  text: string
  finish?: boolean
  movable?: boolean
  next?: { label: string, run: () => void }
}

type TourState = ReturnType<typeof useTour>

// Measure actual controls. A canvas may have several artifact labels, including offscreen ones.
function findControl(selector: string | undefined, scrollable = false) {
  if (!selector) return
  return Array.from(document.querySelectorAll<HTMLElement>(selector)).find(node => {
    const box = node.getBoundingClientRect()
    return box.width && box.height && getComputedStyle(node).visibility === 'visible' &&
      (box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight ||
        scrollable && node.closest('dialog[open]'))
  })
}

function position(tip: HTMLElement, ring: HTMLElement, anchor: HTMLElement | undefined, movable: boolean, moved: boolean) {
  const viewport = window.visualViewport
  const left = (viewport?.offsetLeft ?? 0) + 10
  const top = (viewport?.offsetTop ?? 0) + 10
  const right = left + (viewport?.width ?? innerWidth) - 20
  const bottom = top + (viewport?.height ?? innerHeight) - 20
  const box = anchor?.getBoundingClientRect()
  const gap = 16
  tip.style.width = Math.min(310, right - left) + 'px'
  const width = tip.offsetWidth
  const center = (left + right - width) / 2
  let x = center
  let y = top
  let available = bottom - top
  if (movable) {
    const height = Math.min(available, tip.scrollHeight + tip.offsetHeight - tip.clientHeight)
    let lowerBottom = bottom - 94
    y = lowerBottom - tip.scrollHeight
    // An embedded preview has its own dock above the bottom of the canvas.
    const dock = findControl('.review-embedded [data-tour="pick"][aria-pressed="true"]')
      ?.closest('.review-toolbar')?.getBoundingClientRect()
    if (dock && dock.bottom > y && dock.top < y + tip.scrollHeight + gap) {
      if (right - dock.right >= width + gap) x = right - width
      else if (dock.left - left >= width + gap) x = left
      else {
        lowerBottom = dock.top - gap
        y = lowerBottom - tip.scrollHeight
      }
    }
    // Moving the tip must uncover its previous position, even in landscape.
    const overlaps = Math.max(top, y) < top + height + gap && Math.abs(x - center) < width + gap
    if (overlaps && right - left >= 2 * width + gap) {
      const lowerRight = x >= center
      x = moved === lowerRight ? left : right - width
      if (moved) y = top
    } else if (overlaps) {
      // On a short, narrow viewport, split the vertical space and scroll the card.
      const minHeight = Math.min(height, 64)
      const end = lowerBottom - top >= 2 * minHeight + gap ? lowerBottom : bottom
      available = Math.floor((end - top - gap) / 2)
      y = moved ? top : end - Math.min(height, available)
    } else if (moved) {
      x = center
      y = top
    }
  }
  ring.hidden = !box
  if (box) {
    Object.assign(ring.style, { left: box.left - 3 + 'px', top: box.top - 3 + 'px',
      width: box.width + 6 + 'px', height: box.height + 6 + 'px' })
    const above = box.top - gap - top
    const below = bottom - box.bottom - gap
    if (box.top > top + 56 && box.bottom < bottom - 56 &&
      (box.left - left >= width + gap || right - box.right >= width + gap)) {
      x = box.left - left >= width + gap ? box.left - gap - width : box.right + gap
      y = box.top + (box.height - tip.scrollHeight) / 2
    } else {
      x = box.left + (box.width - width) / 2
      available = Math.max(above, below)
      y = above >= below ? box.top - gap - tip.scrollHeight - 2 : box.bottom + gap
    }
  }
  tip.style.maxHeight = Math.max(48, available) + 'px'
  tip.style.left = Math.max(left, Math.min(x, right - width)) + 'px'
  tip.style.top = Math.max(top, Math.min(y, bottom - tip.offsetHeight)) + 'px'
}

export function Tour({ tour, step, total }: { tour: TourState, step: TourStep, total: number }) {
  const { theme } = useReviewTheme()
  const tip = useRef<HTMLDivElement>(null)
  const ring = useRef<HTMLDivElement>(null)
  const [moved, setMoved] = useState(false)
  const invite = tour.phase === 'invite'
  const [container, setContainer] = useState<Element>(document.body)
  const anchor = useRef<HTMLElement | undefined>(undefined)
  const title = tour.surface === 'canvas' ? 'Canvas tour' : 'Review tour'

  useLayoutEffect(() => {
    visited.add(tour.key)
    if (profileTour(tour.surface) !== undefined) return void rememberTour(tour.surface)
    try { localStorage.setItem(tour.key, 'seen') } catch { /* Remember for this tab. */ }
  }, [tour.key, tour.surface])

  useLayoutEffect(() => {
    const card = tip.current!
    const highlight = ring.current!
    let revealed = false
    function layout() {
      const control = findControl(step.target) ?? findControl(step.target, true)
      const root = control?.closest('dialog:modal') ?? document.querySelector('dialog:modal') ?? document.body
      if (root !== container) { setContainer(root); return }
      if (!revealed && control?.closest('dialog[open]')) {
        revealed = true
        control.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
      anchor.current = control
      position(card, highlight, findControl(step.target), !!step.movable, moved)
    }
    layout()
    // A manual popover escapes clipping and transforms on the phone drawer.
    if (card.isConnected) card.parentElement!.showPopover?.()
    layout()
    const observer = new ResizeObserver(layout)
    observer.observe(card)
    if (anchor.current) observer.observe(anchor.current)
    window.visualViewport?.addEventListener('resize', layout)
    window.visualViewport?.addEventListener('scroll', layout)
    window.addEventListener('resize', layout)
    document.addEventListener('scroll', layout, true)
    document.addEventListener('animationend', layout)
    document.addEventListener('transitionend', layout)
    return () => {
      observer.disconnect()
      window.visualViewport?.removeEventListener('resize', layout)
      window.visualViewport?.removeEventListener('scroll', layout)
      window.removeEventListener('resize', layout)
      document.removeEventListener('scroll', layout, true)
      document.removeEventListener('animationend', layout)
      document.removeEventListener('transitionend', layout)
    }
  }, [step.target, step.index, container, invite, step.movable, moved])

  function exit() {
    if (tip.current?.contains(document.activeElement)) {
      const control = anchor.current?.closest<HTMLElement>('button, textarea, [tabindex]') ??
        anchor.current?.querySelector<HTMLElement>('button, input') ??
        findControl(tour.surface === 'review' ? '[data-tour="expand"]' : '.canvas-comment-area, .canvas-dock button')
      control?.focus({ preventScroll: true })
    }
    tour.exit()
  }

  useLayoutEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.isComposing) return
      if (!invite) { event.preventDefault(); event.stopPropagation() }
      exit()
    }
    function outside(event: PointerEvent) {
      if (invite && !tip.current?.contains(event.target as Node)) tour.exit()
    }
    window.addEventListener('keydown', handleEscape, true)
    window.addEventListener('pointerdown', outside, true)
    return () => {
      window.removeEventListener('keydown', handleEscape, true)
      window.removeEventListener('pointerdown', outside, true)
    }
  })

  return createPortal(<div popover="manual" data-ui className="tour-layer" onKeyDown={event => event.stopPropagation()}>
    <div ref={ring} hidden={invite} aria-hidden="true" className={invite ? 'hidden' : 'tour-ring'} />
    <div role="region" aria-label={title} ref={tip} className="pointer-events-auto fixed overflow-auto rounded-surface border border-solid border-border bg-panel px-3 py-2 text-sm text-ink shadow-lift">
      <div className="flex items-center gap-2">
        <img alt="" width={20} height={17} src={theme === 'dark' ? darkSymbol : lightSymbol} />
        <strong className="flex-1">{title}</strong>
        {step.movable && <Button onClick={() => setMoved(value => !value)}>Move tip</Button>}
        {invite ? <>
          <Button onClick={exit}>Skip tour</Button>
          <Button variant="primary" onClick={() => {
            tour.start()
            anchor.current?.focus({ preventScroll: true })
          }}>Start tour</Button>
        </> : <Button onClick={exit}>Exit tour</Button>}
      </div>
      {!invite && <div className="pb-1" aria-live="polite" aria-atomic="true">
        <span className="sr-only">Step {step.index} of {total}.</span>
        <h2 className="my-1 inbox-heading">{step.title}</h2>
        <p className="m-0 text-muted">{step.text}</p>
        <div className="mt-3 flex gap-1" aria-hidden="true">
          {Array.from({ length: total }, (_, index) => <i key={index}
            className={'h-1 flex-1 rounded-control ' + (index < step.index ? 'bg-action' : 'bg-active')} />)}
        </div>
        {(step.next || step.finish) && <div className="mt-2 flex justify-end">
          <Button variant="primary" onClick={step.next?.run ?? exit}>{step.next?.label ?? 'Finish tour'}</Button>
        </div>}
      </div>}
    </div>
  </div>, container)
}

import { useLayoutEffect, useRef } from 'react'
import type { ReactNode, RefObject } from 'react'
import { screenPoint } from './geometry'
import type { Bounds, Camera, Point } from './model'

const gap = 10
const chrome = ':scope .canvas-dock, :scope > :is(.canvas-status, .canvas-follow, .canvas-connect-hint, .canvas-path-actions, .canvas-recovery, .canvas-discussion, .canvas-picker, .canvas-inspector, .canvas-minimap, .canvas-view-panel, .canvas-view-exit, .canvas-zen-exit, .canvas-transfer-export-job), ' +
  ':scope > .canvas-review-overlay > .inbox-drawer, .canvas-artifact-label, .canvas-frame-title, .canvas-rotate, .canvas-resize, .canvas-endpoint, .canvas-library-panel, .canvas-pin, [aria-label="Thread pins"] button, .canvas-shape-label[data-label-position]'

function overlap(a: Bounds, b: Bounds) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return Math.max(0, w) * Math.max(0, h)
}

function place(selection: Bounds, viewport: Bounds, { w, h }: Pick<Bounds, 'w' | 'h'>, obstructions: Bounds[]): Point {
  const center = { x: selection.x + (selection.w - w) / 2, y: selection.y + (selection.h - h) / 2 }
  const above = selection.y - h - gap
  const below = selection.y + selection.h + gap
  const left = selection.x - w - gap
  const right = selection.x + selection.w + gap
  const candidates = [{ x: center.x, y: above }, { x: center.x, y: below },
    { x: right, y: center.y }, { x: left, y: center.y }]

  // Shift along the selection when a dock or panel blocks a centered position.
  for (const box of obstructions) {
    for (const x of [box.x - w - gap, box.x + box.w + gap]) candidates.push({ x, y: above }, { x, y: below })
    for (const y of [box.y - h - gap, box.y + box.h + gap]) candidates.push({ x: left, y }, { x: right, y })
  }

  let best = candidates[0]!
  let bestOverlap = Infinity
  for (const point of candidates) {
    const x = Math.max(viewport.x + gap, Math.min(point.x, viewport.x + viewport.w - w - gap))
    const y = Math.max(viewport.y + gap, Math.min(point.y, viewport.y + viewport.h - h - gap))
    const candidate = { x, y, w, h }
    const covered = overlap(candidate, selection) + 4 * obstructions.reduce((sum, box) => sum + overlap(candidate, box), 0)
    if (!covered) return candidate
    if (covered < bestOverlap) {
      best = candidate
      bestOverlap = covered
    }
  }
  return best
}

function bounds(element: Element, parent: DOMRect): Bounds {
  const box = element.getBoundingClientRect()
  return { x: box.left - parent.left, y: box.top - parent.top, w: box.width, h: box.height }
}

export function SelectionToolbar({ selection, view, stage, children }: {
  selection: Bounds[], view: Camera, stage: RefObject<HTMLElement | null>, children: ReactNode
}) {
  const toolbar = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = toolbar.current
    const surface = stage.current
    const app = surface?.parentElement
    if (!element || !surface || !app || !selection.length) return
    let obstructions = Array.from(app.querySelectorAll(chrome))
    const boxes = selection.map(box => ({ ...screenPoint(box, view), w: box.w * view.zoom, h: box.h * view.zoom }))
    const x = Math.min(...boxes.map(box => box.x))
    const y = Math.min(...boxes.map(box => box.y))
    const right = Math.max(...boxes.map(box => box.x + box.w))
    const bottom = Math.max(...boxes.map(box => box.y + box.h))
    const projected = { x, y, w: right - x, h: bottom - y }

    const update = () => {
      const parent = app.getBoundingClientRect()
      const viewport = bounds(surface, parent)
      const visual = window.visualViewport
      if (visual) {
        const top = Math.max(viewport.y, visual.offsetTop - parent.top)
        const left = Math.max(viewport.x, visual.offsetLeft - parent.left)
        viewport.h = Math.max(0, Math.min(viewport.y + viewport.h, visual.offsetTop + visual.height - parent.top) - top)
        viewport.w = Math.max(0, Math.min(viewport.x + viewport.w, visual.offsetLeft + visual.width - parent.left) - left)
        viewport.x = left; viewport.y = top
      }
      const chromeBounds = obstructions.flatMap(item => {
        if (getComputedStyle(item).visibility === 'hidden') return []
        const box = bounds(item, parent)
        return box.w && box.h ? [box] : []
      })
      const stageBounds = bounds(surface, parent)
      const projectedLeft = projected.x + stageBounds.x, projectedTop = projected.y + stageBounds.y
      const anchor = { x: Math.max(projectedLeft, viewport.x), y: Math.max(projectedTop, viewport.y),
        w: Math.max(0, Math.min(projectedLeft + projected.w, viewport.x + viewport.w) - Math.max(projectedLeft, viewport.x)),
        h: Math.max(0, Math.min(projectedTop + projected.h, viewport.y + viewport.h) - Math.max(projectedTop, viewport.y)) }
      const size = element.getBoundingClientRect()
      const point = place(anchor, viewport, { w: size.width, h: size.height }, chromeBounds)
      element.style.translate = `${point.x}px ${point.y}px`
    }

    update()
    const resize = new ResizeObserver(update)
    function observe() {
      resize.disconnect()
      obstructions = Array.from(app!.querySelectorAll(chrome))
      for (const item of [element!, surface!, ...obstructions]) resize.observe(item)
      update()
    }
    observe()
    const mutation = new MutationObserver(observe)
    mutation.observe(app, { childList: true, subtree: true })
    window.visualViewport?.addEventListener('resize', update)
    window.visualViewport?.addEventListener('scroll', update)
    return () => { resize.disconnect(); mutation.disconnect(); window.visualViewport?.removeEventListener('resize', update); window.visualViewport?.removeEventListener('scroll', update) }
  }, [selection, stage, view])

  return <div ref={toolbar} className="canvas-panel canvas-arrange" role="group" aria-label="Selection tools">{children}</div>
}

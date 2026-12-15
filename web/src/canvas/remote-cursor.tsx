import { Bot, MousePointer2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { screenPoint } from './geometry'
import { personColor, personName } from './marks'
import type { Camera, Point, Presence } from './model'

export function RemoteCursor({ person, x, y, view, size }: Point & {
  person: Presence, view: Camera, size: { w: number, h: number }
}) {
  const [position, setPosition] = useState({ x, y })
  const current = useRef(position)
  const zoom = useRef(view.zoom)
  useLayoutEffect(() => { zoom.current = view.zoom }, [view.zoom])
  useLayoutEffect(() => {
    const start = current.current
    const dx = x - start.x
    const dy = y - start.y
    const distance = Math.hypot(dx, dy) * zoom.current
    function place(point: Point) {
      current.current = point
      setPosition(point)
    }
    if (!distance) return
    if (!person.agent || distance < 3 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      place({ x, y })
      return
    }
    // Animate in board coordinates so panning and zooming stay in sync with the drawing.
    const duration = Math.min(720, 140 + 16 * Math.sqrt(distance))
    let elapsed = 0
    let previous = performance.now()
    let frame = requestAnimationFrame(step)
    function step(now: number) {
      // A delayed first frame should still show the path after a busy render.
      elapsed += Math.min(64, Math.max(0, now - previous))
      previous = now
      const t = elapsed / duration
      if (t >= 1) return place({ x, y })
      const progress = t * t * (3 - 2 * t)
      const bend = Math.sin(progress * Math.PI) * Math.min(0.055, 32 / distance)
      place({ x: start.x + progress * dx - bend * dy, y: start.y + progress * dy + bend * dx })
      frame = requestAnimationFrame(step)
    }
    return () => cancelAnimationFrame(frame)
  }, [x, y, person.agent])

  const point = screenPoint(position, view)
  return <div className="canvas-cursor" data-left={point.x > size.w - 160 || undefined}
    data-above={point.y > size.h - 48 || undefined} aria-hidden="true"
    style={{ left: point.x, top: point.y, '--collaborator': personColor(person) } as CSSProperties}>
    <MousePointer2 fill="currentColor" /><span>{person.agent && <Bot size={12} />}{personName(person)}</span>
  </div>
}

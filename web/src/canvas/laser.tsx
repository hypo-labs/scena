import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PointerEvent } from 'react'
import { requestId } from '../request-id'
import { screenPoint, worldPoint } from './geometry'
import type { Camera, Laser, Point, Presence } from './model'
import './laser.css'

const duration = 1400

export function useLaser(active: boolean, onChange: (laser?: Laser, cursor?: Point) => void) {
  const [laser, setLaser] = useState<Laser>()
  const current = useRef<Laser>(undefined)
  const timeout = useRef(0)
  const callback = useRef(onChange)
  useLayoutEffect(() => { callback.current = onChange }, [onChange])

  function clear() {
    window.clearTimeout(timeout.current)
    current.current = undefined
    setLaser(undefined)
    callback.current()
  }

  function point(event: PointerEvent<HTMLElement>, camera: Camera) {
    if (!active || event.pointerType !== 'mouse' && !event.buttons ||
        event.target instanceof Element && event.target.closest('[data-ui]')) return
    const bounds = event.currentTarget.getBoundingClientRect()
    const position = worldPoint({ x: event.clientX - bounds.left, y: event.clientY - bounds.top }, camera)
    const time = Date.now()
    const previous = current.current
    const points = previous?.points.filter(item => item[2] <= time && time - item[2] < duration) ?? []
    const last = points.at(-1)
    if (last && Math.hypot(position.x - last[0], position.y - last[1]) * camera.zoom < 2 && time - last[2] < 40) return
    const next: Laser = {
      id: points.length && previous ? previous.id : requestId(),
      points: [...points.slice(-127), [position.x, position.y, time]],
    }
    current.current = next
    setLaser(next)
    callback.current(next, position)
    window.clearTimeout(timeout.current)
    timeout.current = window.setTimeout(clear, duration)
  }

  useEffect(() => {
    if (!active && current.current) clear()
    return () => window.clearTimeout(timeout.current)
  }, [active])

  return { laser, point, clear }
}

function Trail({ laser, camera, local }: { laser: Laser, camera: Camera, local: boolean }) {
  const latest = laser.points.at(-1)?.[2] ?? 0
  const [clock, setClock] = useState(Date.now)
  const received = useRef({ latest, at: Date.now() })
  useLayoutEffect(() => {
    if (received.current.latest !== latest) received.current = { latest, at: Date.now() }
  }, [latest])
  useEffect(() => {
    let frame = 0
    const tick = () => {
      const now = Date.now()
      setClock(now)
      if (now - (local ? latest : received.current.at) < duration) frame = requestAnimationFrame(tick)
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [latest, local])
  const offset = local ? 0 : received.current.at - latest
  const points = laser.points.map(([x, y, time]) => ({
    ...screenPoint({ x, y }, camera), opacity: Math.max(0, Math.min(1, 1 - (clock - time - offset) / duration)),
  }))
  const end = points.at(-1)
  return <g>
    {points.slice(1).map((point, index) => point.opacity > 0 && <line key={laser.points[index + 1]![2] + ':' + index}
      x1={points[index]!.x} y1={points[index]!.y} x2={point.x} y2={point.y}
      opacity={point.opacity} strokeWidth={Math.max(1, 4 * point.opacity)} />)}
    {end && end.opacity > 0 && <circle cx={end.x} cy={end.y} r={4} opacity={end.opacity} />}
  </g>
}

export function LaserLayer({ local, collaborators, camera }: { local?: Laser, collaborators: Presence[], camera: Camera }) {
  return <svg className="canvas-laser-layer" aria-hidden="true">
    {local && <Trail key={local.id} laser={local} camera={camera} local />}
    {collaborators.map(person => person.laser && <Trail key={person.session + person.laser.id} laser={person.laser} camera={camera} local={false} />)}
  </svg>
}

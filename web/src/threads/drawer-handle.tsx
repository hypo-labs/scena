import { useLayoutEffect, useRef } from 'react'
import type { PointerEvent, RefObject } from 'react'
import type { DrawerSize } from './thread-panel'

type Drag = {
  id: number
  start: number
  samples: { y: number, time: number }[]
}

type Props = {
  drawerRef: RefObject<HTMLDialogElement | null>
  size: DrawerSize
  onSize: (size: DrawerSize) => void
  onClose: () => void
}

export function DrawerHandle({ drawerRef, size, onSize, onClose }: Props) {
  const drag = useRef<Drag | null>(null)
  const motion = useRef<{ animation: Animation, dismiss: boolean } | null>(null)

  useLayoutEffect(() => () => {
    motion.current?.animation.cancel()
    drawerRef.current?.style.removeProperty('transform')
  }, [drawerRef])

  function finish(event: PointerEvent<HTMLDivElement>) {
    const panel = drawerRef.current
    const active = drag.current
    if (!panel || !active || active.id !== event.pointerId) return
    drag.current = null
    const delta = event.clientY - active.start
    const release = event.type === 'pointerup'
    // Ignore stale velocity if the user pauses before lifting their finger.
    const sample = active.samples.find(point => event.timeStamp - point.time <= 100)
    const flick = !!sample && delta >= 40 && event.clientY - sample.y > 0.75 * (event.timeStamp - sample.time)
    const distance = panel.offsetHeight * (size === 'expanded' ? 0.4 : 0.25)
    const dismiss = release && (delta >= distance || flick)
    const from = panel.style.transform
    panel.style.removeProperty('transform')
    if (release && size === 'medium' && delta <= -28) return onSize('expanded')
    if (release && size === 'expanded' && delta >= 28 && !dismiss) return onSize('medium')
    if (!from || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (dismiss) onClose()
      return
    }
    const animation = panel.animate([
      { transform: from },
      { transform: dismiss ? 'translateY(100%)' : 'translateY(0)' },
    ], { duration: dismiss ? 140 : 180, easing: 'ease-out', fill: dismiss ? 'forwards' : 'none' })
    motion.current = { animation, dismiss }
    if (dismiss) animation.onfinish = onClose
  }

  return <div aria-hidden="true" className="grid h-5 shrink-0 touch-none cursor-ns-resize place-items-center"
    onPointerDown={event => {
      if (drag.current || motion.current?.dismiss || event.button !== 0 || !event.isPrimary) return
      motion.current?.animation.cancel()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, start: event.clientY, samples: [{ y: event.clientY, time: event.timeStamp }] }
    }}
    onPointerMove={event => {
      const active = drag.current
      const panel = drawerRef.current
      if (!active || active.id !== event.pointerId || !panel) return
      active.samples = active.samples.filter(point => event.timeStamp - point.time <= 100)
      active.samples.push({ y: event.clientY, time: event.timeStamp })
      panel.style.transform = `translateY(${Math.max(0, event.clientY - active.start)}px)`
    }}
    onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}>
    <span className="h-1 w-[34px] rounded-control bg-border" />
  </div>
}

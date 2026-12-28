import { Dialog } from '@base-ui/react/dialog'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { Button } from '../ui/controls'
import { MenuItem } from '../ui/menu'

type Vector = [number, number, number]

// Two strong changes in opposite directions distinguish a shake from a single bump.
export function shakeDetector() {
  let last: Vector | undefined
  let peak: { time: number, delta: Vector, length: number } | undefined
  let sample = -Infinity
  return (time: number, value: Vector) => {
    if (time - sample < 60) return false
    const previous = last
    last = value
    const gap = time - sample
    sample = time
    if (!previous || gap >= 600) {
      peak = undefined
      return false
    }
    const delta: Vector = [value[0] - previous[0], value[1] - previous[1], value[2] - previous[2]]
    const length = Math.hypot(...delta)
    if (length < 8) return false
    const prior = peak
    peak = { time, delta, length }
    if (!prior || time - prior.time >= 600) return false
    const dot = delta[0] * prior.delta[0] + delta[1] * prior.delta[1] + delta[2] * prior.delta[2]
    return dot < -0.35 * length * prior.length
  }
}

type Motion = 'off' | 'on' | 'unavailable'

async function allowMotion(): Promise<Motion> {
  const motion = window.DeviceMotionEvent as typeof DeviceMotionEvent & { requestPermission?: () => Promise<string> }
  try {
    if (!window.isSecureContext || !motion) return 'unavailable'
    return !motion.requestPermission || await motion.requestPermission() === 'granted' ? 'on' : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

export function useMobileControls(available: boolean, collapse: () => void) {
  const [hidden, setHidden] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [motion, setMotion] = useState<Motion>('off')
  const [hint, setHint] = useState('')
  const request = useRef(0)

  useEffect(() => {
    if (!available) {
      setHidden(false)
      setConfirm(false)
      setHint('')
    }
    return () => { request.current++ }
  }, [available])
  useEffect(() => {
    if (!hint) return
    const timer = window.setTimeout(() => setHint(''), 3500)
    return () => clearTimeout(timer)
  }, [hint])

  function restore() {
    if (!hidden) return
    setHidden(false)
    setHint('')
  }
  function hide(state: Motion) {
    collapse()
    setHidden(true)
    setHint(state === 'on' ? 'Shake or press and hold to show controls.' :
      'Motion unavailable. Press and hold for one second to show controls.')
  }
  async function enable(andHide: boolean) {
    const id = ++request.current
    const state = motion === 'off' ? await allowMotion() : motion
    if (request.current !== id) return
    setMotion(state)
    setConfirm(false)
    if (andHide) hide(state)
    else setHint(state === 'on' ? 'Shake to show or hide controls.' : 'Motion access is unavailable.')
  }

  const toggle = useEffectEvent(() => {
    if (hidden) restore()
    else if (!document.querySelector('[role="menu"], [role="dialog"], dialog[open]')) hide(motion)
  })
  useEffect(() => {
    if (!available || motion !== 'on' || confirm) return
    const readyAt = performance.now() + 1250
    const detect = shakeDetector()
    function listen(event: DeviceMotionEvent) {
      const now = performance.now()
      if (document.hidden || now < readyAt) return
      const a = event.accelerationIncludingGravity ?? event.acceleration
      if (a?.x == null || a.y == null || a.z == null) return
      if (detect(now, [a.x, a.y, a.z])) toggle()
    }
    window.addEventListener('devicemotion', listen)
    return () => window.removeEventListener('devicemotion', listen)
  }, [available, motion, hidden, confirm])

  const canShake = motion !== 'unavailable' && window.isSecureContext && !!window.DeviceMotionEvent
  return {
    hidden: available && hidden,
    restore,
    menu: available && <>
      <MenuItem onClick={() => setConfirm(true)}>Hide controls</MenuItem>
      {canShake && <MenuItem onClick={() => {
        if (motion === 'on') setMotion('off')
        else void enable(false)
      }}>{motion === 'on' ? 'Turn off shake controls' : 'Shake to show or hide controls'}</MenuItem>}
    </>,
    feedback: available && <>
      {hint && <div role="status" data-ui className="pointer-events-none absolute top-4 left-1/2 z-10 w-max max-w-[90%] -translate-x-1/2 rounded-surface bg-panel p-3 text-sm shadow-lift">{hint}</div>}
      {hidden && <Button className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-10 focus:bg-panel" onClick={restore}>Show review controls</Button>}
      <Dialog.Root open={confirm} onOpenChange={open => {
        if (!open) request.current++
        setConfirm(open)
      }}>
        <Dialog.Portal>
          <Dialog.Backdrop data-ui className="identity-backdrop fixed inset-0 z-30" />
          <Dialog.Viewport data-ui className="fixed inset-0 z-30 grid place-items-center overflow-auto p-4">
            <Dialog.Popup className="identity-popup w-full max-w-[400px] rounded-surface border border-solid border-border bg-panel outline-none">
              <Dialog.Title className="review-heading m-0">Hide controls?</Dialog.Title>
              <Dialog.Description className="my-4 text-sm leading-relaxed text-muted">
                {canShake ? 'Shake your phone to show or hide the review controls. Allow motion access if prompted.' : 'Motion access is unavailable.'}
                {' '}Press and hold the page for one second to show the controls even without motion access.
              </Dialog.Description>
              <div className="flex justify-end gap-2 text-sm">
                <Dialog.Close render={<Button size="form" />}>Cancel</Dialog.Close>
                <Button size="form" variant="primary" onClick={() => void enable(true)}>Hide controls</Button>
              </div>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
    </>,
  }
}

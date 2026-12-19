import { useEffect, useEffectEvent, useLayoutEffect, useState } from 'react'
import { isRecord } from '../preview/preview-protocol'
import { requestId } from '../request-id'
import type { WriteProgress } from '../review/use-review'
import { validBoardId, validCamera } from './model'
import type { Camera } from './model'
import { shared } from './share'

type Destination = { type: 'open', id: string } | { type: 'history', visit: CanvasVisit }
export type CanvasView = { camera: Camera, selection: string[] }
type Level = { id: string, title: string, view: CanvasView }
export type CanvasVisit = { id: string, visitId: string, user?: string, parents: Level[], view?: CanvasView }

function validView(value: unknown): value is CanvasView {
  return isRecord(value) && validCamera(value.camera) && Array.isArray(value.selection) &&
    value.selection.every(id => typeof id === 'string')
}

function validLevel(value: unknown): value is Level {
  return isRecord(value) && validBoardId(value.id) && typeof value.title === 'string' && validView(value.view)
}

// The same canvas can have several parents. Only this visit knows the path taken.
export function readVisit(initial: string, user?: string, visitViews?: Map<string, CanvasView>): CanvasVisit {
  const id = location.pathname.match(/^\/boards\/([a-f0-9-]+)$/)?.[1] ?? initial
  const data: unknown = history.state?.canvas
  if (!shared && isRecord(data) && data.id === id && data.user === user &&
      Array.isArray(data.parents) && data.parents.every(validLevel) &&
      (data.view === undefined || validView(data.view))) {
    const visitId = validBoardId(data.visitId) ? data.visitId : requestId()
    return { id, visitId, user, parents: data.parents, view: visitViews?.get(visitId) ?? data.view }
  }
  return { id, visitId: requestId(), user, parents: [] }
}

const path = (id: string) => '/boards/' + encodeURIComponent(id)

export function useCanvasHistory(visit: CanvasVisit, navigate: (next: CanvasVisit) => void,
  visitViews: Map<string, CanvasView>, title: string | undefined, view: CanvasView, enabled: boolean,
  savingBoard: boolean, boardFailed: boolean, busy: () => boolean) {
  const { id, visitId, user, parents } = visit
  const [entry] = useState(() => window.navigation?.currentEntry?.key)
  const [waiting, setWaiting] = useState<Destination & { failed?: boolean }>()
  const [pendingWrites, setPendingWrites] = useState(0)
  const saving = savingBoard || pendingWrites > 0
  const failed = boardFailed || !!waiting?.failed
  const trackWrite: WriteProgress = state => {
    setPendingWrites(count => count + (state === 'pending' ? 1 : -1))
    // A failed receipt cancels just the navigation that was waiting for it.
    if (state === 'failed') setWaiting(target => target && { ...target, failed: true })
  }
  const current = { ...visit, view: title === undefined ? visit.view : view }

  // Give each history entry its own visit identity, including repeated visits
  // to the same board. Older entries get an identity when their editor mounts.
  useLayoutEffect(() => {
    if (enabled && location.pathname === path(id)) {
      history.replaceState({ canvas: visit }, '')
      visitViews.delete(visitId)
    }
  }, [enabled, visit, visitViews])

  // Persist settled views for reload without serializing the path on every
  // frame of a pinch or pan. Back and Forward also use the in-memory view.
  const remember = useEffectEvent(() => {
    if (location.pathname === path(id) && history.state?.canvas?.visitId === visitId) {
      history.replaceState({ canvas: current }, '')
      visitViews.delete(visitId)
    }
  })
  useEffect(() => {
    if (!enabled || title === undefined) return
    const timer = window.setTimeout(() => remember(), 500)
    return () => clearTimeout(timer)
  }, [enabled, title, view.camera, view.selection])

  function open(target: string) {
    if (!enabled || id === target || !validBoardId(target) || location.pathname !== path(id) ||
      history.state?.canvas?.visitId !== visitId) return
    if (busy() || saving) {
      setWaiting({ type: 'open', id: target })
      return
    }
    const ancestor = parents.findIndex(level => level.id === target)
    if (ancestor < 0 && title === undefined) return
    const next: CanvasVisit = { id: target, visitId: requestId(), user,
      parents: ancestor >= 0 ? parents.slice(0, ancestor) : [...parents, { id, title: title || 'Canvas', view }],
      view: ancestor >= 0 ? parents[ancestor]!.view : undefined,
    }

    // A preview iframe can add its own entries. An ancestor is a destination,
    // never a fixed offset from the current browser history index.
    history.replaceState({ canvas: current }, '')
    visitViews.delete(visitId)
    history.pushState({ canvas: next }, '', path(target))
    navigate(next)
  }

  const traverse = useEffectEvent(() => {
    // Native traversal has already moved the cursor, so retain the departing
    // view until its own history entry becomes current again.
    if (current.view) visitViews.set(visitId, current.view)
    const next = readVisit(id, user, visitViews)
    // Back/Forward has already moved the browser cursor. Keep the editor alive
    // while saving without rewriting this entry or discarding the forward stack.
    if (next.visitId === visitId) return setWaiting(undefined)
    if (!busy() && !saving) return navigate(next)
    setWaiting({ type: 'history', visit: next })
  })

  useLayoutEffect(() => {
    if (!enabled) return
    const pop = () => traverse()
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  }, [enabled])

  const resume = useEffectEvent((target: Destination) => {
    if (target.type === 'open') {
      if (!failed) open(target.id)
      return
    }
    if (location.pathname !== path(target.visit.id) || history.state?.canvas?.visitId !== target.visit.visitId &&
        validBoardId(history.state?.canvas?.visitId)) return
    if (!failed) {
      // The departing editor stays interactive while the write is pending.
      if (current.view) visitViews.set(visitId, current.view)
      return navigate(target.visit)
    }
    // Return to this exact visit on rejection. Older browsers lack entry keys.
    if (entry) window.navigation.traverseTo(entry)
    else history.pushState({ canvas: current }, '', path(id))
  })
  useLayoutEffect(() => {
    if (!waiting || (saving && !failed)) return
    setWaiting(undefined)
    resume(waiting)
  }, [waiting, saving, failed])

  useLayoutEffect(() => {
    if (!saving || !enabled) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [saving, enabled])

  return { open, waiting, trackWrite }
}

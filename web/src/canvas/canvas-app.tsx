import { createPortal } from 'react-dom'
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  History, Copy, Focus, Frame, Group, MessageSquarePlus, Pencil, Maximize, MessagesSquare, Minus,
  Minimize2, Plus, Redo2, Send, Trash2, Undo2, Ungroup, X,
} from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import type { Session } from '../access/hosted-api'
import darkSymbol from '../assets/scena-symbol-dark.svg?no-inline'
import lightSymbol from '../assets/scena-symbol-light.svg?no-inline'
import { useReviewTheme } from '../ui/review-theme'
import { requestId } from '../request-id'
import { ArtifactCard } from './artifact-card'
import type { ArtifactStatus } from './artifact-card'
import { ArtifactPicker, ThreadPanel, CanvasInbox, useInboxFilters } from './board-panels'
import type { ReviewChoice, ReviewInboxThread, ThreadTarget } from './board-panels'
import { clippedBounds, clippingFrame, frameClipPath, fitCamera, intersects, origin, visibleBounds,
  worldBounds, worldPoint, zoomAt } from './geometry'
import { RemoteCursor } from './remote-cursor'
import { MarkLayer, personName, ResizeHandle, SelectionMarks, TextCard, ThreadPin } from './marks'
import type { Camera, CanvasObject, Point } from './model'
import { tools } from './tools'
import type { Tool } from './tools'
import { useBoard } from './use-board'
import { BoardReviewSync } from '../review/board-review-sync'
import { phoneReviewLayout } from '../review/review-app'
import type { Snapshot } from '../review/use-review'
import { useCanvasGestures } from './use-canvas-gestures'
import type { Attachment } from './use-canvas-gestures'
import { CanvasAccess } from './canvas-access'
import { shared, boardReviewHeaders, local } from './share'
import { Participants, viewFor } from './participants'
import { canGroupSelection, canWrap, deletionChanges, duplicateSelection, frameSelection, groupSelection, movingObjects, placeInFrame, removesLastPlacement, reparentMoved, ungroupSelection } from './structure'
import { FrameCard } from './frame-card'
import { ImageCard, useImages } from './images'
import { AgentHistory, AgentRequest, RequestNotice, observeRequest } from './send-to-agent'
import type { AgentDraft, RequestStatus } from './send-to-agent'
import { SelectionTools } from './selection-tools'
import { SelectionToolbar } from './selection-toolbar'
import { useCanvasClipboard } from './use-canvas-clipboard'
import './canvas.css'

const params = new URLSearchParams(location.search)
const capture = params.get('capture') === '1'
const clean = capture && params.get('clean') === '1'
const empty: CanvasObject[] = []
type RequestSource = { type: 'selection' | 'area' | 'canvas-thread' } |
  { type: 'post', reply?: string, point?: Point } |
  { type: 'review-thread', thread: string, artifact: string, review: string }
type CanvasRequest = { key: string, source: RequestSource, draft: AgentDraft, opener?: HTMLElement }

function numberParam(name: string, fallback: number) {
  const value = params.get(name)
  return value !== null && Number.isFinite(Number(value)) ? Number(value) : fallback
}
const captureCamera = { x: numberParam('x', 0), y: numberParam('y', 0), zoom: numberParam('zoom', 1) > 0 ? numberParam('zoom', 1) : 1 }

export function CanvasApp({ id, session, onSessionEnded }: {
  id: string, session?: Session, onSessionEnded?: () => void
}) {
  const { theme } = useReviewTheme()
  const [reviewReads] = useState(() => new BoardReviewSync<Snapshot>())
  const sync = useBoard(id, capture, session, onSessionEnded, () => reviewReads.revalidate())
  const { board } = sync
  const source = board?.objects ?? empty
  const canEdit = !capture && board?.role === 'editor'
  const canComment = !capture && (board?.role === 'commenter' || board?.role === 'editor')
  const [request, setRequest] = useState<CanvasRequest>()
  const [agentHistory, setAgentHistory] = useState(false)
  const [agentStatus, setAgentStatus] = useState<{ status: RequestStatus, modal?: Element | null }>()
  const requestDrafts = useRef(new Map<string, AgentDraft>())
  const requestSending = useRef(false)
  const activeRequest = useRef<string | undefined>(undefined)
  useLayoutEffect(() => { activeRequest.current = request?.key }, [request?.key])
  const historyButton = useRef<HTMLButtonElement>(null)
  const [tool, setTool] = useState<Tool>('select')
  const [selection, setSelection] = useState<string[]>([])
  const [camera, setCamera] = useState<Camera>(capture ? captureCamera : origin)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [space, setSpace] = useState(false)
  const [editing, setEditing] = useState<{ id: string, initial?: string }>()
  const [commentRequest, setCommentRequest] = useState<{ id: string, nonce: string }>()
  const [focus, setFocus] = useState<string>()
  const [openPreview, setOpenPreview] = useState<string>()
  const [openReview, setOpenReview] = useState<{ artifact: string, request?: { thread: string, nonce: string }, fromInbox?: boolean }>()
  const [reviewSnapshots, setReviewSnapshots] = useState<Record<string, Snapshot>>({})
  const [reviewOverlay, setReviewOverlay] = useState<HTMLDivElement | null>(null)
  const exitFocusButton = useRef<HTMLButtonElement>(null)
  const focusOpener = useRef<HTMLButtonElement>(null)
  const inboxButton = useRef<HTMLButtonElement>(null)
  const [picker, setPicker] = useState(false)
  const inboxFilters = useInboxFilters()
  const [threads, setThreads] = useState(false)
  const [threadId, setThreadId] = useState<string>()
  const [threadTarget, setThreadTarget] = useState<ThreadTarget>()
  const [follow, setFollow] = useState<string>()
  const [artifactStatuses, setArtifactStatuses] = useState<Record<string, ArtifactStatus>>({})
  const stage = useRef<HTMLElement>(null)
  const pointer = useRef<Point>(undefined)
  const fitsOnLoad = useRef(false)
  const sourceMap = new Map(source.map(object => [object.id, object]))
  const focused = focus && focus === openPreview && sourceMap.has(focus)
  const selected = selection.filter(id => sourceMap.has(id))
  const collaborators = board ? sync.participants : []
  const followed = collaborators.find(person => person.session === follow)
  const followingView = followed && viewFor(followed, sourceMap, size.w, size.h)
  const view = followingView ?? camera
  const name = session?.user.name || session?.user.email || 'Reviewer ' + sync.presenceId.slice(0, 4)
  useEffect(() => {
    if (capture) return
    function revalidate() {
      if (!document.hidden) reviewReads.revalidate()
    }
    document.addEventListener('visibilitychange', revalidate)
    window.addEventListener('online', revalidate)
    return () => {
      document.removeEventListener('visibilitychange', revalidate)
      window.removeEventListener('online', revalidate)
    }
  }, [reviewReads])

  const activeTool = tool === 'thread' && !canComment || tool !== 'select' && tool !== 'hand' && tool !== 'thread' && !canEdit
    ? 'select' : tool

  useEffect(() => {
    if (canComment) return
    setThreadTarget(undefined)
  }, [canComment])

  function announce() {
    if (capture) return
    sync.announce({ name, x: pointer.current?.x, y: pointer.current?.y,
      selection: selected, camera: view, activity: openPreview && sourceMap.has(openPreview) ? 'Previewing an artifact' : undefined })
  }

  function setCursor(point?: Point) {
    pointer.current = point
    announce()
  }

  function interruptFollow() {
    if (followingView) setCamera(followingView)
    setFollow(undefined)
  }

  function startRequest(source: RequestSource, selection: string[], opener?: HTMLElement, message = '') {
    if (!board || !canComment || requestSending.current) return
    const key = JSON.stringify([source, [...selection].sort()])
    const saved = requestDrafts.current.get(key)
    setAgentHistory(false)
    setPicker(false)
    setAgentStatus(undefined)
    if (source.type === 'area' || source.type === 'selection') interruptFollow()
    // A free pin captures only what intersects its point, without opening the area picker.
    const point = source.type === 'post' && !selection.length ? source.point : undefined
    const region = point ? { x: point.x - .5, y: point.y - .5, w: 1, h: 1 } : undefined
    const draft = saved && (source.type !== 'post' || saved.attempt) ? saved : {
      context: observeRequest(board, selection, artifactStatuses, sync.pending || !!gestures.objectDraft.length, region),
      message, target: saved?.target ?? '',
    }
    requestDrafts.current.set(key, draft)
    setRequest({ key, source, opener, draft })
  }

  function updateRequest(key: string, draft: AgentDraft) {
    requestDrafts.current.set(key, draft)
    setRequest(current => current?.key === key ? { ...current, draft } : current)
  }

  function restoreRequestFocus(opener?: HTMLElement) {
    requestAnimationFrame(() => {
      if (opener?.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true })
      else if (!document.querySelector('dialog:modal')) stage.current?.focus({ preventScroll: true })
    })
  }

  function closeRequest(current = request, outcome?: RequestStatus, canvasThread?: string) {
    if (!current || (outcome === undefined && requestSending.current)) return
    const drawer = current.source.type === 'review-thread'
      ? reviewOverlay?.querySelector('dialog:has([data-agent-panel])') : null
    if (outcome !== undefined) {
      requestDrafts.current.delete(current.key)
      if (canvasThread || outcome === 'expired') sync.refresh()
      if (current.source.type === 'post' && (openThread || activeRequest.current === current.key)) {
        sync.clearSubmitted(openThread, current.draft.message)
      }
      if (activeRequest.current !== current.key) return
      if (canvasThread) {
        if (current.source.type === 'post') {
          setThreadTarget(undefined)
        } else closeThreadTarget()
        setThreadId(canvasThread)
        setOpenReview(undefined)
      }
      setAgentStatus({ status: outcome, modal: drawer?.closest(':modal') })
    }
    setRequest(active => active?.key === current.key ? undefined : active)
    restoreRequestFocus(current.opener ?? drawer?.querySelector<HTMLElement>('[data-agent-opener]') ?? undefined)
  }

  useEffect(() => {
    if (!agentStatus) return
    const timer = window.setTimeout(() => setAgentStatus(undefined), 5500)
    return () => window.clearTimeout(timer)
  }, [agentStatus])

  function toolChoice(next: Tool) {
    setTool(next)
    setOpenPreview(undefined)
    gestures.reset()
  }

  function addText(kind: 'note' | 'text', point: Point, attachment?: Attachment) {
    if (attachment && !sourceMap.has(attachment.id)) return sync.reportConflict()
    const object: CanvasObject = {
      id: requestId(), kind, x: point.x - (attachment?.point.x ?? 0), y: point.y - (attachment?.point.y ?? 0),
      w: kind === 'note' ? 196 : 228, h: kind === 'note' ? 146 : 86, text: '',
      anchor: attachment?.id, revision: attachment?.revision,
    }
    sync.update([placeInFrame(object, sourceMap, point)])
    setSelection([object.id])
    setEditing({ id: object.id, initial: object.text })
    setTool('select')
  }

  function inspectComment(objectId: string) {
    setPicker(false)
    setAgentHistory(false)
    if (local && !boardReviewHeaders(sourceMap.get(objectId)?.review ?? '').Authorization) {
      sync.setNotice(`To comment on HTML, open this canvas with scena board open ${id}`)
      return
    }
    interruptFollow()
    closeThread()
    setSelection([objectId])
    setOpenPreview(objectId)
    setOpenReview(undefined)
    setCommentRequest({ id: objectId, nonce: requestId() })
    setTool('select')
  }

  function addThread(point: Point, object?: CanvasObject) {
    if (object && !sourceMap.has(object.id)) return sync.reportConflict()
    if (object?.kind === 'artifact') return inspectComment(object.id)
    const bounds = object && worldBounds(object, sourceMap)
    const revision = object && (artifactStatuses[object.id]?.revision ?? object.revision)
    setPicker(false)
    setAgentHistory(false)
    closeThread()
    setThreadTarget({ x: point.x - (bounds?.x ?? 0), y: point.y - (bounds?.y ?? 0),
      anchor: object?.id, revision, label: object?.text })
    setTool('select')
  }

  const images = useImages(id, session, canEdit && !focused, point => {
    const rect = stage.current?.getBoundingClientRect()
    return worldPoint(point && rect ? { x: point.x - rect.left, y: point.y - rect.top } : { x: size.w / 2, y: size.h / 2 }, view)
  }, items => {
    sync.update(items.map(item => placeInFrame(item, sourceMap)))
    setSelection(items.map(item => item.id))
    toolChoice('select')
  })

  const canMovePin = canEdit && !focused && !space && activeTool === 'select'
  const gestures = useCanvasGestures({
    camera: view, setCamera, objects: sourceMap, selection: selected, setSelection, tool: activeTool, canEdit, canComment, space,
    addText, addThread, moveThread: sync.moveThread, erase: remove, commit: sync.update, cursor: setCursor,
    interrupt: () => { interruptFollow(); setOpenPreview(undefined) },
    revision: object => artifactStatuses[object]?.revision, conflict: sync.reportConflict,
    activate: object => activateObject(object),
  })
  const clipboardNotice = useCanvasClipboard({
    board: id, objects: sourceMap, selection: selected, canCopy: !!board && !capture && !focused && !request,
    canEdit, position: () => pointer.current ?? worldPoint({ x: size.w / 2, y: size.h / 2 }, view),
    update: sync.update, setSelection: ids => { interruptFollow(); setSelection(ids); toolChoice('select') },
  })
  const overrides = new Map(gestures.objectDraft.map(object => [object.id, object]))
  const objects = source.map(object => {
    const draft = overrides.get(object.id)
    // A drag only owns geometry. Keep live text and replies on the object.
    return draft ? { ...object, x: draft.x, y: draft.y, w: draft.w, h: draft.h } : object
  })
  const byId = new Map(objects.map(object => [object.id, object]))
  const artifacts = objects.filter(object => object.kind === 'artifact')
  const reviewThreads: ReviewInboxThread[] = []
  if (threads) {
    const seenReviews = new Set<string>()
    for (const artifact of artifacts) {
      const snapshot = reviewSnapshots[artifact.id]
      if (!snapshot || snapshot.review !== artifact.review || seenReviews.has(snapshot.review)) continue
      seenReviews.add(snapshot.review)
      for (const thread of snapshot.threads) {
        reviewThreads.push({ artifact: artifact.id, title: snapshot.title || artifact.text || 'HTML preview', thread })
      }
    }
  }
  const displayed = clean ? objects.filter(object => object.kind === 'artifact' || object.kind === 'image') : objects
  const threadObjects = objects.filter(object => object.kind === 'thread')
  const commentItem = selected.length === 1 ? byId.get(selected[0]!) : undefined
  const openThread = threadId && sourceMap.get(threadId) || undefined

  const threadNumber = openThread ? threadObjects.findIndex(item => item.id === openThread.id) + 1 : undefined

  function staleRevision(object: CanvasObject) {
    if (!object.revision) return false
    const seen = new Set([object.id])
    let id = object.anchor ?? object.from
    while (id && !seen.has(id)) {
      seen.add(id)
      const current = artifactStatuses[id]?.revision
      if (current) return current !== object.revision
      id = byId.get(id)?.anchor
    }
    return false
  }

  function fit() {
    interruptFollow()
    const bounds = source.map(object => visibleBounds(object, sourceMap))
    setCamera(fitCamera(bounds, size.w, size.h))
  }

  useLayoutEffect(() => {
    const element = stage.current
    if (!element) return
    const update = () => setSize({ w: element.clientWidth, h: element.clientHeight })
    const resize = new ResizeObserver(update)
    resize.observe(element)
    update()
    return () => resize.disconnect()
  }, [])

  useLayoutEffect(() => {
    if (focused) exitFocusButton.current?.focus({ preventScroll: true })
  }, [focused])

  const fitInitial = useEffectEvent(fit)
  useLayoutEffect(() => {
    if (capture || !board || !size.w || fitsOnLoad.current) return
    fitsOnLoad.current = true
    fitInitial()
  }, [board, size.w])

  useEffect(() => {
    if (!followed && follow) setFollow(undefined)
    if (followingView) setCamera(previous => previous.x === followingView.x && previous.y === followingView.y &&
      previous.zoom === followingView.zoom ? previous : followingView)
  }, [follow, followed, followingView?.x, followingView?.y, followingView?.zoom])
  const refreshPresence = useEffectEvent(announce)
  useEffect(() => {
    refreshPresence()
  }, [camera, followed?.camera, openPreview, selection, session])

  function onSnapshot(objectId: string, snapshot?: Snapshot) {
    setReviewSnapshots(previous => {
      if (previous[objectId] === snapshot) return previous
      const next = { ...previous }
      if (snapshot) next[objectId] = snapshot
      else delete next[objectId]
      return next
    })
  }

  function onPhase(objectId: string, status: ArtifactStatus) {
    setArtifactStatuses(previous => {
      const current = previous[objectId]
      if (current?.phase === status.phase && current.revision === status.revision) return previous
      const displayedRevision = status.phase === 'ready' ? status.revision : current?.displayedRevision
      return { ...previous, [objectId]: { ...status, displayedRevision } }
    })
  }

  const captureBounds = { x: view.x, y: view.y, w: size.w / view.zoom, h: size.h / view.zoom }
  function frameFor(object: CanvasObject) {
    if (!capture && (openPreview === object.id || openReview?.artifact === object.id || editing?.id === object.id || overrides.has(object.id))) return
    return clippingFrame(object, byId)
  }
  function clipFor(object: CanvasObject) {
    return frameClipPath(worldBounds(object, byId), frameFor(object))
  }
  function inView(object: CanvasObject) {
    if (!capture) return true
    const bounds = clippedBounds(object, byId)
    return bounds && intersects(bounds, captureBounds)
  }
  const visibleArtifacts = artifacts.filter(inView)
  const visibleImages = objects.filter(object => object.kind === 'image' && inView(object))
  const rendered = [...visibleArtifacts, ...visibleImages]
  const captureUnavailable = capture && rendered.some(object => artifactStatuses[object.id]?.phase === 'unavailable')
  const captureReady = capture && !!board && size.w > 0 && size.h > 0 &&
    rendered.every(object => artifactStatuses[object.id]?.phase === 'ready')
  useEffect(() => {
    if (!capture) return
    let canceled = false
    if (captureReady) void document.fonts.ready.then(() => {
      if (canceled) return
      document.body.dataset.version = String(board?.version)
      document.body.dataset.ready = 'true'
    })
    else if (captureUnavailable || sync.access) document.body.dataset.captureError = 'true'
    return () => {
      canceled = true
      delete document.body.dataset.ready
      delete document.body.dataset.version
      delete document.body.dataset.captureError
    }
  }, [captureReady, captureUnavailable, sync.access, board?.version])

  function zoom(factor: number, point = { x: size.w / 2, y: size.h / 2 }) {
    interruptFollow()
    setCamera(zoomAt(view, factor, point))
  }

  const wheel = useEffectEvent((event: WheelEvent) => {
    if (capture || !(event.target instanceof Element) || event.target.closest('[data-ui]')) return
    const element = stage.current
    if (!element) return
    event.preventDefault()
    const bounds = element.getBoundingClientRect()
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY) && !event.ctrlKey && !event.metaKey) {
      interruptFollow()
      setCamera({ ...view, x: view.x + event.deltaX / view.zoom, y: view.y + event.deltaY / view.zoom })
    } else {
      const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1
      zoom(Math.exp(-event.deltaY * multiplier * .0015), { x: event.clientX - bounds.left, y: event.clientY - bounds.top })
    }
  })
  useEffect(() => {
    const element = stage.current
    if (!element) return
    const handler = (event: WheelEvent) => wheel(event)
    element.addEventListener('wheel', handler, { passive: false })
    return () => element.removeEventListener('wheel', handler)
  }, [])

  function duplicate() {
    if (!canEdit || !selected.length) return
    const copy = duplicateSelection(selected, sourceMap)
    sync.update(copy.objects)
    setSelection(copy.selection)
  }

  function remove(ids = selected) {
    if (!canEdit) return
    const patch = deletionChanges(ids, sourceMap)
    if (shared && removesLastPlacement(patch.remove, sourceMap)) {
      sync.setNotice('Keep at least one card for each artifact on a shared canvas.')
      return
    }
    if (patch.remove.length) sync.update(patch.put, patch.remove)
    setSelection([])
  }

  function zoomSelection() {
    interruptFollow()
    setCamera(fitCamera(selected.map(id => visibleBounds(byId.get(id)!, byId)), size.w, size.h))
  }

  function nudge(key: string, step: number) {
    const x = key === 'ARROWLEFT' ? -step : key === 'ARROWRIGHT' ? step : 0
    const y = key === 'ARROWUP' ? -step : key === 'ARROWDOWN' ? step : 0
    const roots = movingObjects(selected, sourceMap).filter(item => item.kind !== 'thread' && !item.from && !item.to)
    sync.update(reparentMoved(roots.map(item => ({ ...item, x: item.x + x, y: item.y + y })), sourceMap))
  }

  function wrap() {
    if (!canEdit) return
    const next = frameSelection(selected, sourceMap)
    if (!next) return
    sync.update([next.frame, ...next.children])
    setSelection([next.frame.id])
    setEditing({ id: next.frame.id, initial: next.frame.text })
  }

  function group(ungroup = false) {
    if (!canEdit) return
    const changes = (ungroup ? ungroupSelection : groupSelection)(selected, sourceMap)
    if (!changes.length) return
    sync.update(changes)
    setSelection(changes.map(object => object.id))
  }

  function saveText(object: CanvasObject, text: string) {
    if (editing?.id !== object.id) return
    setEditing(undefined)
    if (object.text === editing.initial || text === object.text) sync.update([{ ...object, text }])
    else { sync.reportConflict(); sync.recover(text) }
  }

  function closeThreadTarget() {
    if (threadTarget && sync.readDraft()) {
      const id = request?.source.type === 'post' && request.draft.attempt?.attempt
      if (id && requestSending.current) sync.parkPin(id, sync.readDraft())
      else {
        const posted = id && source.some(item => item.messages?.some(message => message.id === id))
        if (!posted && sync.readDraft().trim()) sync.recover(sync.readDraft())
        sync.editDraft(undefined, '')
      }
    }
    setThreadTarget(undefined)
  }

  function closeThread() {
    closeThreadTarget()
    if (request?.source.type === 'canvas-thread' || request?.source.type === 'post') setRequest(undefined)
    setThreadId(undefined)
  }

  function showThread(thread: CanvasObject, reveal = false) {
    setPicker(false)
    setAgentHistory(false)
    closeThreadTarget()
    if (request?.source.type === 'post' ||
      request?.source.type === 'canvas-thread' && request.draft.context.selection[0] !== thread.id) setRequest(undefined)
    setThreadId(thread.id)
    if (reveal) {
      const bounds = worldBounds(thread, byId)
      interruptFollow()
      setCamera({ ...view, x: bounds.x - size.w / view.zoom / 2, y: bounds.y - size.h / view.zoom / 2 })
    }
  }

  function bringArtifactIntoView(object: CanvasObject, peekUnderDrawer = false) {
    if (focused && focus === object.id) return
    const bounds = worldBounds(object, byId)
    if (peekUnderDrawer) {
      const fitted = fitCamera([bounds], size.w, size.h)
      const zoom = Math.min(view.zoom, fitted.zoom)
      interruptFollow()
      setCamera({ x: bounds.x + (bounds.w - size.w / zoom) / 2, y: bounds.y - 48 - 4 / zoom, zoom })
      return
    }
    // Leave room for the title and the floating canvas controls.
    const workspace = { x: view.x + 12 / view.zoom, y: view.y + 52 / view.zoom,
      w: (size.w - 24) / view.zoom, h: (size.h - 124) / view.zoom }
    if (!followingView && bounds.x >= workspace.x && bounds.y >= workspace.y &&
        bounds.x + bounds.w <= workspace.x + workspace.w && bounds.y + bounds.h <= workspace.y + workspace.h) return
    interruptFollow()
    setCamera(fitCamera([bounds], size.w, size.h))
  }

  const keepReviewInView = useEffectEvent(() => {
    const artifact = openReview && byId.get(openReview.artifact)
    if (artifact) bringArtifactIntoView(artifact, window.matchMedia(phoneReviewLayout).matches)
  })
  useLayoutEffect(() => { keepReviewInView() }, [size.w, size.h])

  function openReviewThread(artifactId: string, threadId: string, fromInbox = false) {
    const artifact = byId.get(artifactId)
    if (artifact?.kind !== 'artifact') return
    if (focused && focus !== artifactId) exitFocus()
    bringArtifactIntoView(artifact)
    setPicker(false)
    setAgentHistory(false)
    setThreads(false)
    closeThread()
    setOpenReview({ artifact: artifactId, request: { thread: threadId, nonce: requestId() }, fromInbox })
  }

  function exitFocus() {
    setFocus(undefined)
    setOpenPreview(undefined)
    requestAnimationFrame(() => {
      const opener = focusOpener.current
      focusOpener.current = null
      ;(opener?.isConnected && !opener.disabled ? opener : stage.current)?.focus({ preventScroll: true })
    })
  }

  function activateObject(object: CanvasObject) {
    if (canEdit && (object.kind === 'note' || object.kind === 'text' || object.kind === 'frame')) setEditing({ id: object.id, initial: object.text })
    if (object.kind === 'artifact') setOpenPreview(current => current === object.id ? undefined : object.id)
    if (object.kind === 'thread') showThread(object)
  }

  function editSelected() {
    const object = selected.length === 1 && sourceMap.get(selected[0]!)
    if (object) activateObject(object)
  }

  const key = useEffectEvent((event: KeyboardEvent) => {
    if (capture || event.defaultPrevented || event.target instanceof HTMLElement &&
      (event.target.closest('dialog, [role="dialog"], [data-agent-panel]') || event.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName))) return
    if (event.key === 'Escape' && request) {
      event.preventDefault()
      closeRequest()
      return
    }
    if (focused) {
      if (event.key === 'Escape') {
        event.preventDefault()
        exitFocus()
      }
      return
    }
    const pressed = event.key.toUpperCase()
    const command = event.ctrlKey || event.metaKey
    if (pressed === 'ESCAPE') {
      setEditing(undefined)
      setFocus(undefined)
      setOpenPreview(undefined)
      setOpenReview(undefined)
      closeThread()
      setPicker(false)
      setThreads(false)
      setSelection([])
      gestures.reset()
      interruptFollow()
    } else if (pressed === ' ' && !(event.target instanceof HTMLButtonElement)) {
      setSpace(true)
    } else if (command && pressed === 'Z') {
      if (!canEdit) return
      sync.travel(event.shiftKey ? 'redo' : 'undo')
    } else if (command && pressed === 'Y') {
      if (!canEdit) return
      sync.travel('redo')
    } else if (command && pressed === 'G' && canEdit && selected.length) {
      group(event.shiftKey)
    } else if (command && event.altKey && pressed === 'F' && canEdit) {
      wrap()
    } else if (command && pressed === 'D') {
      if (!canEdit) return
      duplicate()
    } else if (command && pressed === 'A') {
      if (!board) return
      setSelection(source.map(object => object.id))
    } else if (command || event.altKey) return
    else if (pressed === 'DELETE' || pressed === 'BACKSPACE') remove()
    else if (pressed === 'ENTER' && event.target === stage.current) editSelected()
    else if (pressed.startsWith('ARROW') && canEdit && selected.length) nudge(pressed, event.shiftKey ? 10 : 1)
    else if (event.shiftKey && event.code === 'Digit2' && selected.length) zoomSelection()
    else if (pressed === '0' || (event.shiftKey && event.code === 'Digit1')) fit()
    else if (pressed === '+' || pressed === '=') zoom(1.25)
    else if (pressed === '-') zoom(.8)
    else {
      const choice = tools.find(tool => tool.key === pressed)
      if (!choice || choice.id === 'thread' && !canComment || !['select', 'hand', 'thread'].includes(choice.id) && !canEdit) return
      toolChoice(choice.id)
    }
    event.preventDefault()
  })

  useEffect(() => {
    const down = (event: KeyboardEvent) => key(event)
    const up = (event: KeyboardEvent) => { if (event.key === ' ') setSpace(false) }
    const reset = () => setSpace(false)
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', reset)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', reset)
    }
  }, [])

  function attach(review: ReviewChoice) {
    const center = worldPoint({ x: size.w / 2, y: size.h / 2 }, view)
    const w = 480
    const h = 296
    const bounds = { x: center.x - w / 2, y: center.y - h / 2, w, h }
    for (const object of artifacts) {
      const other = worldBounds(object, byId)
      if (intersects(bounds, other)) bounds.x = other.x + other.w + 76
    }
    const object: CanvasObject = { id: requestId(), kind: 'artifact', ...bounds, review: review.review, text: review.title }
    sync.update([placeInFrame(object, sourceMap)])
    setSelection([object.id])
    setPicker(false)
    setCamera({ ...view, x: bounds.x + (w - size.w / view.zoom) / 2 })
    setFollow(undefined)
  }

  function combine() {
    const target = openThread ?? threadTarget
    if (!target) return
    const selection = openThread ? [openThread.id] : target.anchor ? [target.anchor] : []
    startRequest({ type: 'post', reply: openThread?.id,
      point: openThread ? undefined : { x: target.x, y: target.y } }, selection, undefined, sync.readDraft(openThread))
  }

  function post(text: string) {
    if (!canComment) return
    const message = { id: requestId(), name, text }
    if (openThread) {
      sync.update([{ ...openThread, messages: [...openThread.messages ?? [], message] }], [], false)
      sync.editDraft(openThread, '')
    } else if (threadTarget) {
      const { x, y, anchor, revision } = threadTarget
      const thread: CanvasObject = { id: requestId(), kind: 'thread', x, y, w: 24, h: 24,
        anchor, revision, messages: [message] }
      sync.update([thread], [], false)
      sync.editDraft(undefined, '')
      setThreadTarget(undefined)
      setThreadId(thread.id)
    }
  }

  const gridStep = 24 * view.zoom * Math.max(1, 2 ** Math.ceil(Math.log2(.6 / view.zoom)))
  const style = {
    '--canvas-grid': Math.max(gridStep, 7),
    backgroundPosition: `${-view.x * view.zoom % gridStep}px ${-view.y * view.zoom % gridStep}px`,
    '--canvas-inverse-zoom': 1 / view.zoom,
  } as CSSProperties
  const status = sync.access || (!sync.online ? 'Reconnecting…' : '') || sync.notice || clipboardNotice || (sync.pending ? 'Saving…' : '')
  const selectedNote = selected.length === 1 ? byId.get(selected[0]!) : undefined
  const nonThreadSelection = selected.some(id => byId.get(id)?.kind !== 'thread')
  const receipt = agentStatus && <RequestNotice status={agentStatus.status} />
  const composingPost = request?.source.type === 'post' && request.source.reply === openThread?.id
  const requestEditor = board && canComment && request && <AgentRequest key={request.key} board={board} session={session}
    author={name} post={composingPost && request.source.type === 'post' ? {
      point: request.source.point, reply: !!openThread, onEdit: (text, attempt) => sync.editDraft(openThread, text, attempt),
    } : undefined}
    draft={request.draft} update={draft => updateRequest(request.key, typeof draft === 'function'
      ? draft(requestDrafts.current.get(request.key) ?? request.draft) : draft)} objects={byId} previews={artifactStatuses} view={view} size={size}
    pending={sync.pending || !!gestures.objectDraft.length} people={collaborators}
    onClose={() => closeRequest(request)} onSent={(outcome, thread) => closeRequest(request, outcome, thread)} onConflict={sync.refresh}
    onWorking={(working, attempt) => {
      requestSending.current = working
      if (working || !attempt || request.source.type !== 'post' || request.source.reply) return
      const saved = requestDrafts.current.get(request.key)
      if (saved?.feedback?.kind === 'retry') {
        sync.checkPin(attempt)
        sync.refresh()
      } else sync.finishPin(attempt, !saved)
    }}
    onPick={() => { interruptFollow(); setOpenPreview(undefined); gestures.reset() }}
    reviewSource={request.source.type === 'review-thread' ? { review: request.source.review, thread: request.source.thread } : undefined}
    threadLabel={composingPost ? 'Canvas comment' : request.source.type === 'canvas-thread' ? `Canvas thread #${threadNumber}` :
      request.source.type === 'review-thread' ? 'Review thread' : undefined} />

  return <div className="canvas-app" data-focus={focused || undefined} data-capture={capture || undefined}>
    {!capture && <header className="canvas-header">
      {shared ? <img src={theme === 'dark' ? darkSymbol : lightSymbol} alt="Scena" width={26} height={22} /> :
        <a href="/" className="canvas-home" aria-label="Scena catalog">
          <img src={theme === 'dark' ? darkSymbol : lightSymbol} alt="" width={26} height={22} />
        </a>}
      <h1 title={board?.title}>{board?.title ?? 'Canvas'}</h1>
      {board && !canEdit && <span className="canvas-role">{board.role === 'commenter' ? 'Can comment' : 'View only'}</span>}
      <Participants people={collaborators} width={size.w} follow={follow} toggle={id => follow === id ? interruptFollow() : setFollow(id)} />
      <div className="canvas-header-actions">
        {focused && <button ref={exitFocusButton} type="button" className={buttonClass} data-ui
          aria-label="Exit focus" title="Exit focus (Esc)" onClick={exitFocus}><Minimize2 aria-hidden="true" /></button>}
        {canComment && !focused && <button type="button" title="Select area for agent" aria-label="Select area for agent" className={buttonClass + ' canvas-send'}
          aria-expanded={request?.source.type === 'area'} onClick={event => {
            interruptFollow()
            setOpenPreview(undefined)
            gestures.reset()
            startRequest({ type: 'area' }, [], event.currentTarget)
          }}><Send /><span>Send area</span></button>}
        {canComment && !focused && <button type="button" ref={historyButton} className={buttonClass + ' canvas-send'}
          aria-label="Recent requests" title="Recent requests" aria-expanded={agentHistory} onClick={() => { setPicker(false); setAgentHistory(!agentHistory) }}>
          <History /><span>Requests</span>
        </button>}
        {board?.manage_access && session && <CanvasAccess board={id} session={session} />}
        {!focused && !shared && <button type="button" className={buttonClass + ' canvas-primary review-button-primary'} disabled={!canEdit} aria-label="Add artifact" title="Add artifact"
          aria-expanded={picker} onClick={() => { setAgentHistory(false); setPicker(!picker); setOpenPreview(undefined) }}><Plus /><span>Artifact</span></button>}
      </div>
    </header>}

    <main ref={stage} className="canvas-stage" data-tool={space ? 'hand' : activeTool} data-preview={!!openPreview || undefined} data-dragging={gestures.dragging || undefined}
      {...images.drop} style={style} aria-label="Canvas workspace" tabIndex={capture ? -1 : 0}
      onPointerDown={capture ? undefined : event => {
        if (event.target instanceof Element && !event.target.closest('[data-ui]')) stage.current?.focus({ preventScroll: true })
        gestures.start(event)
      }}
      onPointerMove={capture ? undefined : gestures.move} onPointerUp={capture ? undefined : gestures.finish}
      onPointerCancel={gestures.cancel} onPointerLeave={() => setCursor()} onLostPointerCapture={gestures.cancel}>
      <div className="canvas-world" style={{ transform: `scale(${view.zoom}) translate(${-view.x}px, ${-view.y}px)` }}>
        {displayed.filter(object => object.kind === 'frame').map(object =>
          <FrameCard key={object.id} object={object} bounds={worldBounds(object, byId)} canEdit={canEdit}
            selected={selected.includes(object.id)} editing={editing?.id === object.id}
            onEdit={() => activateObject(object)} onCancel={() => setEditing(undefined)} onSave={text => saveText(object, text)} />)}
        {gestures.markDraft?.kind === 'frame' && <FrameCard draft object={gestures.markDraft} bounds={gestures.markDraft} />}
        {visibleImages.map(object => <ImageCard clipPath={clipFor(object)} key={object.id + object.image} object={object} board={id}
          saved={sync.savedImages.has(object.image ?? '')} bounds={worldBounds(object, byId)} selected={selected.includes(object.id)}
          onPhase={ready => onPhase(object.id, { phase: ready ? 'ready' : 'unavailable' })} />)}
        {!clean && <MarkLayer objects={displayed} byId={byId} moving={new Set(overrides.keys())} draft={gestures.markDraft} staleRevision={staleRevision} />}
        {visibleArtifacts.map(object => <ArtifactCard clipped={clipFor(object) ? clippedBounds(object, byId) ?? null : undefined}
          key={object.id + (object.review ?? '')} object={object}
          bounds={worldBounds(object, byId)} viewport={captureBounds} reads={reviewReads} focusMode={!!focused}
          capture={capture} boardId={id} boardRole={board?.role}
          session={session} scale={focused && openPreview === object.id ? 1 : view.zoom}
          reviewPanel={{
            open: openReview?.artifact === object.id && !picker && !agentHistory,
            request: openReview?.artifact === object.id ? openReview.request : undefined,
            overlay: reviewOverlay, inbox: threads || agentHistory,
            onOpen: () => {
              setThreads(false)
              setPicker(false)
              setAgentHistory(false)
              closeThread()
              setOpenReview(current => current?.artifact === object.id ? current : { artifact: object.id })
            },
            onClose: () => setOpenReview(current => current?.artifact === object.id ? undefined : current),
            onReveal: peekUnderDrawer => bringArtifactIntoView(object, peekUnderDrawer),
            onReturn: () => {
              if (openReview?.artifact !== object.id || !openReview.fromInbox) return false
              setThreads(true)
              const thread = openReview.request?.thread
              requestAnimationFrame(() => {
                const row = Array.from(document.querySelectorAll<HTMLButtonElement>('.canvas-discussion [data-thread-row]'))
                  .find(button => button.dataset.threadRow === 'review:' + thread)
                ;(row || inboxButton.current)?.focus({ preventScroll: true })
              })
              return true
            },
          }}
          commentRequest={commentRequest?.id === object.id ? commentRequest.nonce : undefined}
          onSendReview={canComment ? (threadId, text, opener) => {
            if (object.review) startRequest({ type: 'review-thread', thread: threadId, artifact: object.id, review: object.review },
              [object.id], opener, text.slice(0, 2000))
          } : undefined}
          agentRequest={request?.source.type === 'review-thread' && request.source.artifact === object.id && requestEditor ?
            { thread: request.source.thread, editor: requestEditor } : undefined}
          onComment={canComment ? () => inspectComment(object.id) : undefined}
          selected={selected.includes(object.id) || gestures.connectFrom === object.id} active={openPreview === object.id}
          onFocus={button => {
            focusOpener.current = button
            setFocus(object.id)
            setOpenPreview(object.id)
            setSelection([object.id])
            setTool('select')
            setPicker(false)
            setThreads(false)
            closeThread()
            interruptFollow()
          }}
          onExitFocus={focused && focus === object.id ? exitFocus : undefined}
          onFallbackFocus={() => {
            const control = focused ? exitFocusButton.current : inboxButton.current
            ;(control ?? stage.current)?.focus({ preventScroll: true })
          }}
          onActivate={() => { setOpenPreview(openPreview === object.id ? undefined : object.id); setTool('select'); setSelection([object.id]) }}
          onPhase={onPhase} onSnapshot={onSnapshot}>
          {canEdit && selected.includes(object.id) && <ResizeHandle />}
        </ArtifactCard>)}
        {displayed.filter(object => object.kind === 'note' || object.kind === 'text').map(object =>
          <TextCard clipPath={clipFor(object)} key={object.id} object={object} bounds={worldBounds(object, byId)}
            selected={selected.includes(object.id) || gestures.connectFrom === object.id} editing={canEdit && editing?.id === object.id}
            staleRevision={staleRevision(object)} canEdit={canEdit} onCancel={() => setEditing(undefined)}
            onSave={text => saveText(object, text)} />)}
        {!clean && threadObjects.map((object, index) => <ThreadPin key={object.id} object={object}
          bounds={worldBounds(object, byId)} number={index + 1} selected={threadId === object.id} movable={canMovePin}
          onOpen={() => showThread(object)} />)}
        {!capture && <SelectionMarks selected={gestures.connectFrom ? [...new Set([...selected, gestures.connectFrom])] : selected}
          collaborators={collaborators} objects={byId} canResize={canEdit} />}
        {gestures.eraseDraft.map(id => {
          const object = byId.get(id)
          if (!object) return null
          const b = visibleBounds(object, byId)
          return <div key={id} className="canvas-marquee" style={{ left: b.x, top: b.y, width: b.w, height: b.h }} />
        })}
        {gestures.marquee && <div className="canvas-marquee" style={{ left: gestures.marquee.x, top: gestures.marquee.y,
          width: gestures.marquee.w, height: gestures.marquee.h }} />}
      </div>
      {!capture && collaborators.map(person => {
        if (person.x === undefined || person.y === undefined) return null
        return <RemoteCursor key={person.session} person={person} x={person.x} y={person.y} view={view} size={size} />
      })}
    </main>
    <div ref={setReviewOverlay} className="canvas-review-overlay" />

    {!capture && <>
      {images.feedback}
      {request && (request.source.type === 'selection' || request.source.type === 'area') && requestEditor}
      {board && canComment && agentHistory && <AgentHistory board={board}
        hasThread={(artifact, id) => !!reviewSnapshots[artifact]?.threads.some(thread => thread.thread === id)}
        onReview={(artifact, thread) => openReviewThread(artifact, thread, true)}
        onThread={thread => { setOpenReview(undefined); setThreads(true); showThread(thread, true) }} onClose={() => {
        setAgentHistory(false)
        restoreRequestFocus(historyButton.current ?? undefined)
      }} />}
      {agentStatus?.modal ? createPortal(<div className="agent-thread-notice" role="status">{receipt}</div>, agentStatus.modal)
        : <div className="agent-notice" role="status">{receipt && <span>{receipt}</span>}</div>}
      {!board && <div className="canvas-empty" role={sync.access ? 'alert' : 'status'}>
        <h2>{sync.access || (sync.online ? 'Loading board…' : 'Reconnecting…')}</h2>
        {sync.access && !shared && <a href="/">Back to catalog</a>}
      </div>}
      {board && !source.length && <div className="canvas-empty">
        <h2>Empty canvas</h2>
        <p>{canEdit ? shared ? 'Choose a canvas tool to get started.' : 'Add an HTML artifact or choose a canvas tool.' : 'The board has no objects yet.'}</p>
      </div>}
      {canComment && !!sync.drafts.length && <section className="canvas-panel canvas-recovery" aria-label="Unsaved draft">
        <h2>Unsaved draft</h2>
        <p role="alert">Copy your text before trying again.</p>
        <textarea readOnly aria-label="Unsaved text" value={sync.drafts[0]} onFocus={event => event.target.select()} />
        <button className={buttonClass} type="button" onClick={sync.dismissDraft}>Discard draft</button>
      </section>}
      {board && status && <div className="canvas-status" role="status">{status}</div>}
      {followed && <button type="button" className={buttonClass + ' canvas-follow'} onClick={interruptFollow}>
        <Focus />Following {personName(followed)}{!followingView && " · Waiting for a selection"} <X />
      </button>}
      {gestures.connectFrom && <p className="canvas-connect-hint" role="status">Choose an object to connect</p>}
      {canComment && !focused && !!selected.length && <SelectionToolbar stage={stage} view={view}
        selection={selected.map(id => {
          const object = byId.get(id)!
          return clippedBounds(object, byId) ?? visibleBounds(object, byId)
        })}>
        {commentItem && ['note', 'draw', 'text', 'rect', 'image', 'ellipse', 'diamond'].includes(commentItem.kind) &&
          <button type="button" aria-label="Comment on selection" title="Comment on selection" className={buttonClass}
            onClick={() => {
              const bounds = visibleBounds(commentItem, byId)
              addThread({ x: bounds.x + bounds.w, y: bounds.y }, commentItem)
            }}><MessageSquarePlus /></button>}
        <button type="button" aria-label="Send to agent" title="Send to agent" className={buttonClass + ' canvas-selection-send'}
          aria-expanded={request?.source.type === 'selection'} onClick={event => startRequest({ type: 'selection' }, selected, event.currentTarget)}>
          <Send aria-hidden="true" /></button>
        {canEdit && nonThreadSelection && <>
        <div className="canvas-divider" aria-hidden="true" />
        <SelectionTools ids={selected} objects={byId} update={sync.update} />
        {canGroupSelection(selected, byId) && <button className={buttonClass} type="button" aria-label="Group" title="Group (Ctrl+G)" onClick={() => group()}><Group /></button>}
        {selected.some(id => byId.get(id)?.group) && <button className={buttonClass} type="button" aria-label="Ungroup" title="Ungroup (Ctrl+Shift+G)" onClick={() => group(true)}><Ungroup /></button>}
        {selectedNote?.kind === 'frame' ? <button className={buttonClass} type="button" aria-label="Rename frame" title="Rename frame" onClick={editSelected}><Pencil /></button> :
          canWrap(selected, byId) &&
          <button className={buttonClass} type="button" aria-label="Frame selection" title="Frame selection" onClick={wrap}><Frame /></button>}
        </>}
      </SelectionToolbar>}
      {board && <nav className="canvas-dock" aria-label="Canvas tools">
        {tools.map(({ id, label, icon: Icon, key }) => {
          const disabled = id === 'thread' ? !canComment : id !== 'select' && id !== 'hand' && !canEdit
          return <Fragment key={id}>
            {(id === 'note' || id === 'rect' || id === 'thread') && <div className="canvas-divider" aria-hidden="true" />}
            <button className={buttonClass} type="button" disabled={disabled} aria-label={label} title={`${label} (${key})`}
              aria-pressed={activeTool === id} onClick={() => toolChoice(id)}><Icon /></button>
          </Fragment>
        })}
        {canEdit && images.button}
        <div className="canvas-divider" aria-hidden="true" />
        <button className={buttonClass} type="button" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canEdit || !sync.history.undo}
          onClick={() => sync.travel('undo')}><Undo2 /></button>
        <button className={buttonClass} type="button" aria-label="Redo" title="Redo (Ctrl+Shift+Z)" disabled={!canEdit || !sync.history.redo}
          onClick={() => sync.travel('redo')}><Redo2 /></button>
        <button className={buttonClass} type="button" aria-label="Duplicate selection" title="Duplicate selection (Ctrl+D)" disabled={!canEdit || !nonThreadSelection}
          onClick={duplicate}><Copy /></button>
        <button className={buttonClass} type="button" aria-label="Delete selection" title="Delete selection" disabled={!canEdit || !nonThreadSelection}
          onClick={() => remove()}><Trash2 /></button>
      </nav>}
      {board && <div className="canvas-zoom" role="group" aria-label="View controls">
        <button className={buttonClass} type="button" aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoom(.8)}><Minus /></button>
        <span>{Math.round(view.zoom * 100)}%</span>
        <button className={buttonClass} type="button" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoom(1.25)}><Plus /></button>
        <button className={buttonClass} type="button" aria-label="Fit canvas" title="Fit canvas (0)" onClick={fit}><Maximize /></button>
        <div className="canvas-divider" aria-hidden="true" />
        <button ref={inboxButton} className={buttonClass} type="button" aria-label="Threads" title="Threads" aria-expanded={threads && !agentHistory && !picker}
          onClick={() => { setAgentHistory(false); setPicker(false); setOpenReview(undefined); setThreads(!threads || picker || agentHistory); closeThread() }}><MessagesSquare /></button>
      </div>}
      {picker && canEdit && <ArtifactPicker onAttach={attach} onClose={() => setPicker(false)} />}
      {board && threads && !openThread && !threadTarget && <CanvasInbox filters={inboxFilters} board={board} threads={threadObjects} reviewThreads={reviewThreads}
        onOpen={thread => showThread(thread, true)} onOpenReview={(artifact, thread) => openReviewThread(artifact, thread, true)}
        onClose={() => setThreads(false)} />}
      {(openThread || canComment && threadTarget) && <ThreadPanel key={openThread?.id ?? 'new'} thread={openThread}
        onCombine={canComment && (!local || boardReviewHeaders().Authorization) ? combine : undefined}
        onSend={canComment && !composingPost ? (thread, opener) => startRequest({ type: 'canvas-thread' }, [thread.id], opener) : undefined}
        agentRequest={composingPost || request?.source.type === 'canvas-thread' && request.draft.context.selection[0] === openThread?.id ? requestEditor : undefined}
        number={threadNumber} onBack={threads ? closeThread : undefined}
        target={threadTarget} canComment={canComment} staleRevision={!!openThread && staleRevision(openThread)}
        draft={sync.readDraft(openThread)} onDraft={text => sync.editDraft(openThread, text)}
        onClose={closeThread} onPost={post}
        rights={openThread ? board?.discussion_access?.[openThread.id] : undefined}
        onDelete={index => {
          if (!openThread) return
          if (index === null) {
            sync.update([], [openThread.id], false)
            closeThread()
          } else {
            const messages = openThread.messages?.map((message, i) =>
              index === i ? { ...message, deleted: true, text: '' } : message)
            sync.update([{ ...openThread, messages }], [], false)
          }
        }}
        onResolve={() => openThread && sync.update([{ ...openThread, resolved: !openThread.resolved }], [], false)} />}
    </>}
  </div>
}

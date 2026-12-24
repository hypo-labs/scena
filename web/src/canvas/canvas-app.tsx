import { createPortal } from 'react-dom'
import { Dialog } from '@base-ui/react/dialog'
import { Menu } from '@base-ui/react/menu'
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import {
  Ellipsis, Focus, MessageSquarePlus, Eye, EyeOff,
  Minimize2, Play, Plus, X,
} from 'lucide-react'
import { buttonClass, fieldClass, IconButton, ReviewButton } from '../ui/review-controls'
import type { Session } from '../access/hosted-api'
import darkSymbol from '../assets/scena-symbol-dark.svg?no-inline'
import lightSymbol from '../assets/scena-symbol-light.svg?no-inline'
import { ThemeMenu, ThemeOptions, useReviewTheme } from '../ui/review-theme'
import { menuItem, menuPopup } from '../ui/menu'
import { usePageTitle } from '../use-page-title'
import { requestId } from '../request-id'
import { ArtifactCard } from './artifact-card'
import { resourceHeaders } from '../local-access'
import { DeleteResourceDialog, DeleteResourceItem, ResourceMenu, type DeleteResource } from '../ui/delete-resource'
import { CanvasCard } from './canvas-card'
import { CanvasPath } from './canvas-path'
import { useCanvasHistory } from './canvas-history'
import type { CanvasView, CanvasVisit } from './canvas-history'
import { DockGuides } from './dock-guides'
import { CanvasTour, useCanvasTour } from './canvas-tour'
import { CanvasDock, CommandButton, CommandChooser, CommandList, CommandPalette, useDockPosition, useMedia } from './canvas-dock'
import type { ArtifactStatus } from './artifact-card'
import { ArtifactPicker, ThreadPanel, CanvasInbox, useInboxFilters } from './board-panels'
import type { CardChoice, ReviewInboxThread, ThreadTarget } from './board-panels'
import { bendMiddle, canBend, lineBend, clippedBounds, clippingFrame, elbowSegments, frameClipPath, fitCamera, intersects, labelBounds, line, lineVertices, origin, transformedPoint, screenPoint, visibleBounds,
  worldBounds, worldPoint, zoomAt } from './geometry'
import { RemoteCursor } from './remote-cursor'
import { MarkLayer, personName, ResizeHandle, SelectionMarks, ShapeLabel, shapeHeight, shapeLabel, TextCard, ThreadPin } from './marks'
import type { Bounds, Camera, CanvasObject, Laser, Point, Presence, SlideCommand, SlidePlayback } from './model'
import { MAX_BOARD_OBJECTS, retainPreviewState, sameObject, validObject } from './model'
import { zoomStyle } from './zoom-style'
import { commandForKey, families, isTool, permitted } from './tools'
import type { Command, CommandControls, Tool, ToolFamily } from './tools'
import { LayerProvider, useLayers } from './layers'
import { useBoard } from './use-board'
import { useDisplayName } from '../review/review-identity'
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
import { ImageCropEditor } from './image-crop-editor'
import { ImageCard, useImages } from './images'
import { useCanvasTransfer } from './canvas-transfer'
import { PublishedSlidesAccess } from './slide-publication'
import { WebEmbed, safeWebAddress } from './web-embed'
import { portableLink } from './portable-link'
import { AgentRequest, RegionPicker, RequestNotice, ThreadRequestStatus, observeRequest, receiptsForThread, requestReadiness, restoreHandoff, useAgentReceipts } from './send-to-agent'
import type { AgentDraft, RequestStatus } from './send-to-agent'
import { SelectionInspector, SelectionTools, ShapeLabelReader } from './selection-tools'
import { fitWorkspace } from './canvas-fit'
import { SelectionToolbar } from './selection-toolbar'
import { bindTextToShape, unbindShapeText, copyAppearance, pasteAppearance, flowchartNext, flowchartSibling, isGeometric, wrapText, unwrapText } from './shape-actions'
import { alignObjects, arrangementCount, distributeObjects, flipObjects, reorderLayers } from './arrangement'
import type { Appearance } from './shape-actions'
import { draggableTool, toolDrag } from './tool-drag'
import { useCanvasClipboard } from './use-canvas-clipboard'
import { Presentation, presentationGraph } from './presentation'
import { Minimap, ObjectSearch, ViewPanel, ViewSettings, sceneBounds, useCanvasViewPreferences } from './canvas-navigation-tools'
import { FramePresentation } from './frame-presentation'
import { orderedSlides, slideContainer } from './slide-model'
import { LaserLayer, useLaser } from './laser'
import { PresentationRemote, type Pairing } from './presentation-remote'
import './canvas.css'

const params = new URLSearchParams(location.search)
const capture = params.get('capture') === '1'
const clean = capture && params.get('clean') === '1'
const empty: CanvasObject[] = []
type RequestSource = { type: 'canvas-thread' } |
  { type: 'review-thread', thread: string, artifact: string, review: string }
type ForwardRequest = { key: string, source: RequestSource, opener?: HTMLElement, automatic?: boolean }
type CommentTarget = ThreadTarget & { key: string, selection: string[], region?: Bounds, opener?: HTMLElement, keepDraft?: boolean }

function numberParam(name: string, fallback: number) {
  const value = params.get(name)
  return value !== null && Number.isFinite(Number(value)) ? Number(value) : fallback
}
const captureCamera = { x: numberParam('x', 0), y: numberParam('y', 0), zoom: numberParam('zoom', 1) > 0 ? numberParam('zoom', 1) : 1 }

export function CanvasApp({ id, session, onSessionEnded, renderAccess, visit, navigate, visitViews, onOpeningChange }: {
  onOpeningChange: (opening: boolean) => void
  visit: CanvasVisit, navigate: (next: CanvasVisit) => void, visitViews: Map<string, CanvasView>
  id: string, session?: Session, onSessionEnded?: () => void, renderAccess?: (id: string, onRetry: () => Promise<unknown>) => ReactNode
}) {
  const { theme } = useReviewTheme()
  const compactHeader = useMedia('(max-width: 599px)')
  const smallHeader = useMedia('(max-width: 360px)')
  const optionsButton = useRef<HTMLButtonElement>(null)
  const [reviewReads] = useState(() => new BoardReviewSync<Snapshot>())
  const sync = useBoard(id, capture, session, onSessionEnded, () => reviewReads.revalidate())
  const { board } = sync
  const opening = !capture && !board && !sync.access && sync.online
  useLayoutEffect(() => onOpeningChange(opening), [opening, onOpeningChange])
  usePageTitle(board?.title.trim() || 'Canvas')
  const source = board?.objects ?? empty
  const [viewOnly, setViewOnly] = useState(false)
  const [zen, setZen] = useState(false)
  const [minimap, setMinimap] = useState(false)
  const [viewPanel, setViewPanel] = useState<'search' | 'objects' | 'preferences'>()
  const { settings: viewSettings, update: updateViewSettings } = useCanvasViewPreferences(id)
  const canEdit = !capture && !viewOnly && board?.role === 'editor'
  const canComment = !capture && !viewOnly && (board?.role === 'commenter' || board?.role === 'editor')
  const tour = useCanvasTour(session?.user.id)
  const localAuthor = !local || (board?.local_author ?? !!boardReviewHeaders(id).Authorization)
  const authorNotice = `Canvas editing and comments are available. For HTML comments, run scena canvas open ${id} --local and open the private launcher.`
  const [deleting, setDeleting] = useState<DeleteResource>()
  const [clearDrawing, setClearDrawing] = useState(false)
  const [request, setRequest] = useState<ForwardRequest>()
  const [areaPicker, setAreaPicker] = useState<HTMLElement>()
  const [agentStatus, setAgentStatus] = useState<{ status: RequestStatus, modal?: Element | null }>()
  const [drafts, setDrafts] = useState(() => new Map<string, AgentDraft>())
  const requestDrafts = useRef(drafts)
  const sendingKeys = useRef(new Set<string>())
  function trackSend(key: string, working: boolean) {
    if (working) sendingKeys.current.add(key)
    else sendingKeys.current.delete(key)
    // A confirmed receipt clears its draft before the request finishes.
    navigation.trackWrite(working ? 'pending' : requestDrafts.current.has(key) ? 'failed' : 'saved')
  }
  const activeRequest = useRef<string | undefined>(undefined)
  useLayoutEffect(() => { activeRequest.current = request?.key }, [request?.key])
  const activePost = useRef<string | undefined>(undefined)
  const [tool, setTool] = useState<Tool>('select')
  const dock = useDockPosition(!!sync.participants.length)
  const [panWithFinger, setPanWithFinger] = useState(false)
  const [remembered, setRemembered] = useState<Record<ToolFamily, Tool>>({ draw: 'draw', shapes: 'rect', connectors: 'arrow', text: 'text' })
  const [creationStyles, setCreationStyles] = useState<Partial<Record<Tool, Appearance>>>(() => {
    try { const entries = Object.entries(JSON.parse(localStorage.getItem('scena.canvas.creation-styles') ?? '{}')); return Object.fromEntries(entries.filter(([tool, style]) => validObject({ id: 'next-mark', kind: tool === 'auto-shape' ? 'draw' : tool === 'bucket' ? 'rect' : tool, x: 0, y: 0, w: 160, h: 100, ...(style as object) }))) } catch { return {} }
  })
  const [creationInspector, setCreationInspector] = useState(false)
  useEffect(() => { try { localStorage.setItem('scena.canvas.creation-styles', JSON.stringify(creationStyles)) } catch { /* Use session settings. */ } }, [creationStyles])
  const [inspector, setInspector] = useState<'style' | 'arrange'>()
  const [palette, setPalette] = useState<{ opener?: HTMLElement, help?: boolean }>()
  const [contextMenu, setContextMenu] = useState<Point>()
  const rightPress = useRef<{ start: Point, object?: string, moved: boolean }>(undefined)
  const inspectorOpener = useRef<HTMLElement>(undefined)
  const viewPanelOpener = useRef<HTMLElement>(undefined)
  const [selection, setSelection] = useState<string[]>(visit.view?.selection ?? [])
  const [camera, setCamera] = useState<Camera>(capture ? captureCamera : visit.view?.camera ?? origin)
  const [dockReady, setDockReady] = useState(false)
  const onDockReady = useCallback(() => setDockReady(true), [])
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [space, setSpace] = useState(false)
  const [editing, setEditing] = useState<{ id: string, initial?: string, h?: number, caret?: number }>()
  const [commentRequest, setCommentRequest] = useState<{ id: string, nonce: string }>()
  const [focus, setFocus] = useState<string>()
  const [presentation, setPresentation] = useState<string>()
  const [framePresentation, setFramePresentation] = useState(false)
  const [followPresenter, setFollowPresenter] = useState<string>()
  const [pairing, setPairing] = useState<Pairing | undefined>(() => {
    const target = params.get('remote')
    const key = location.hash.slice(1)
    const id = params.get('pair')
    return target && id && /^[a-f0-9-]{36}$/i.test(id) && /^[a-f0-9-]{36}$/i.test(target) && /^[a-f0-9-]{36}$/i.test(key) ? { target, key, id } : undefined
  })
  useEffect(() => {
    if (pairing && location.hash.slice(1) === pairing.key) history.replaceState(null, '', location.pathname + location.search)
  }, [pairing])
  const openedInitial = useRef(false)
  const presentButton = useRef<HTMLButtonElement>(null)
  const [openPreview, setOpenPreview] = useState<string>()
  const [openReview, setOpenReview] = useState<{ artifact: string, request?: { thread: string, nonce: string }, fromInbox?: boolean }>()
  const [reviewSnapshots, setReviewSnapshots] = useState<Record<string, Snapshot>>({})
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null)
  const [reviewOverlay, setReviewOverlay] = useState<HTMLDivElement | null>(null)
  const exitFocusButton = useRef<HTMLButtonElement>(null)
  const focusOpener = useRef<() => boolean>(null)
  const inboxButton = useRef<HTMLButtonElement>(null)
  const [picker, setPicker] = useState(false)
  const [linkedFilter] = useState(() => {
    const filter = !capture && new URLSearchParams(location.search).get('threads')
    return filter === 'open' || filter === 'resolved' ? filter : undefined
  })
  const inboxFilters = useInboxFilters(linkedFilter)
  const [threads, setThreads] = useState(!!linkedFilter)
  const [threadId, setThreadId] = useState<string>()
  const [threadTarget, setThreadTarget] = useState<CommentTarget>()
  const [follow, setFollow] = useState<string>()
  const [artifactStatuses, setArtifactStatuses] = useState<Record<string, ArtifactStatus>>({})
  const stage = useRef<HTMLElement>(null)
  const pointer = useRef<Point>(undefined)
  const laserState = useRef<Laser>(undefined)
  const playbackState = useRef<SlidePlayback>(undefined)
  const joinState = useRef<string>(undefined)
  const handState = useRef<boolean>(undefined)
  const commandState = useRef<SlideCommand>(undefined)
  const commandTimer = useRef(0)
  const reactionState = useRef<Presence['reaction']>(undefined)
  const reactionTimer = useRef(0)
  const fitsOnLoad = useRef(!!visit.view)
  const sourceMap = useMemo(() => new Map(source.map(object => [object.id, object])), [source])
  const focused = focus && focus === openPreview && sourceMap.has(focus)
  const selected = selection.filter(id => sourceMap.has(id))
  const collaborators = board ? sync.participants : []
  const spotlightPresenter = collaborators.find(person => person.presentation?.spotlight)
  const followed = collaborators.find(person => person.session === follow)
  const followingView = followed && viewFor(followed, sourceMap, size.w, size.h)
  const view = followingView ?? camera
  const displayName = useDisplayName(local && !session)
  const presenceName = session?.user.name || session?.user.email || 'Reviewer ' + sync.presenceId.slice(0, 4)
  const name = useMemo(() => {
    if (!local || session) return presenceName
    if (!displayName) return 'Reviewer'
    // Canvas messages allow 160 UTF-8 bytes. Never split a multibyte character.
    const { read } = new TextEncoder().encodeInto(displayName, new Uint8Array(160))
    return displayName.slice(0, read)
  }, [displayName, presenceName, session])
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

  const activeTool = permitted(tool, canEdit, canComment) ? tool : 'select'

  useEffect(() => {
    if (canComment) return
    setAreaPicker(undefined)
    setRequest(undefined)
    setThreadTarget(undefined)
  }, [canComment])

  function announce() {
    if (capture) return
    sync.announce({ name: presenceName, x: pointer.current?.x, y: pointer.current?.y,
      selection: selected, camera: view, laser: laserState.current, presentation: playbackState.current, controller: commandState.current, presentation_request: joinState.current, hand_raised: handState.current, reaction: reactionState.current, activity: openPreview && sourceMap.has(openPreview) ? 'Previewing an artifact' : undefined })
  }

  function setCursor(point?: Point) {
    pointer.current = point
    announce()
  }

  function updateLaser(trail?: Laser, position?: Point) {
    laserState.current = trail
    if (position) pointer.current = position
    announce()
  }
  const laser = useLaser(!capture && !presentation && activeTool === 'laser', updateLaser)
  function requestJoin(target?: string) {
    joinState.current = target
    announce()
  }
  function raiseHand(raised: boolean) {
    handState.current = raised || undefined
    announce()
  }
  function updatePlayback(playback?: SlidePlayback) {
    playbackState.current = playback
    announce()
  }
  function sendRemoteCommand(command: SlideCommand) {
    commandState.current = command
    announce()
    window.clearTimeout(commandTimer.current)
    commandTimer.current = window.setTimeout(() => { commandState.current = undefined; announce() }, 1000)
  }
  useEffect(() => () => window.clearTimeout(commandTimer.current), [])

  function updateReaction(reaction: Presence['reaction']) {
    reactionState.current = reaction
    announce()
    window.clearTimeout(reactionTimer.current)
    reactionTimer.current = window.setTimeout(() => { reactionState.current = undefined; announce() }, 4000)
  }
  useEffect(() => () => window.clearTimeout(reactionTimer.current), [])

  function interruptFollow() {
    if (followingView) setCamera(followingView)
    setFollow(undefined)
  }

  function startRequest(source: RequestSource, selection: string[], opener?: HTMLElement, automatic?: boolean) {
    if (!board || !canComment) return
    const key = JSON.stringify([source, [...selection].sort()])
    if (sendingKeys.current.has(key)) return
    const saved = requestDrafts.current.get(key)
    setPicker(false)
    setAgentStatus(undefined)
    const draft = saved ?? newRequestDraft(selection)
    const next = !saved && source.type === 'review-thread' ? restoreHandoff(id, session?.user.id, source, draft) : draft
    updateRequest(key, next)
    setRequest({ key, source, opener, automatic: automatic && !saved && !next.attempt })
  }

  function newRequestDraft(selection: string[], region?: Bounds, message = ''): AgentDraft {
    return {
      context: observeRequest(board!, selection, artifactStatuses, sync.pending || !!gestures.objectDraft.length, region),
      message, target: '',
    }
  }

  function updateRequest(key: string, draft?: AgentDraft) {
    const next = new Map(requestDrafts.current)
    if (draft) next.set(key, draft)
    else next.delete(key)
    requestDrafts.current = next
    setDrafts(next)
  }

  function restoreRequestFocus(opener?: HTMLElement) {
    requestAnimationFrame(() => {
      if (opener?.isConnected && opener.getClientRects().length && getComputedStyle(opener).visibility !== 'hidden') opener.focus({ preventScroll: true })
      if (document.activeElement !== opener && !document.querySelector('dialog:modal')) stage.current?.focus({ preventScroll: true })
    })
  }

  function closeRequest(current = request, outcome?: RequestStatus) {
    if (!current || (outcome === undefined && sendingKeys.current.has(current.key))) return
    const drawer = current.source.type === 'review-thread'
      ? reviewOverlay?.querySelector('dialog:has([data-agent-panel])') : null
    if (outcome !== undefined) {
      updateRequest(current.key)
      if (activeRequest.current !== current.key) return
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

  const defaultKind = activeTool === 'auto-shape' ? 'draw' : activeTool === 'bucket' ? 'rect' : ['draw', 'rect', 'ellipse', 'diamond', 'line', 'arrow', 'note', 'text'].includes(activeTool) ? activeTool as CanvasObject['kind'] : undefined
  const creationObject: CanvasObject | undefined = defaultKind ? { id: 'next-mark', kind: defaultKind, x: 0, y: 0, w: 160, h: 100, ...creationStyles[activeTool] } : undefined
  function applyCreationStyle(item: CanvasObject) {
    const preference = activeTool === 'auto-shape' ? creationStyles['auto-shape'] : creationStyles[item.kind as Tool]
    return preference && activeTool !== 'bucket' ? pasteAppearance(item, { ...preference, style: { ...item.style, ...preference.style } }) : item
  }
  function toolChoice(next: Tool) {
    setTool(next)
    const family = (Object.keys(families) as ToolFamily[]).find(id => families[id].tools.includes(next))
    if (family) setRemembered(current => ({ ...current, [family]: next }))
    setInspector(undefined)
    if (next !== 'laser') setOpenPreview(undefined)
    setActiveEmbed(undefined)
    gestures.reset()
  }

  function addText(kind: 'note' | 'text', point: Point, attachment?: Attachment, size?: Pick<Bounds, 'w' | 'h'>) {
    if (attachment && !sourceMap.has(attachment.id)) return sync.reportConflict()
    const object: CanvasObject = applyCreationStyle({
      id: requestId(), kind, x: point.x - (attachment?.point.x ?? 0), y: point.y - (attachment?.point.y ?? 0),
      w: size?.w ?? (kind === 'note' ? 196 : 228), h: size?.h ?? (kind === 'note' ? 196 : 86), text: '', created_at: kind === 'note' ? Date.now() : undefined,
      anchor: attachment?.id, revision: attachment?.revision,
    })
    sync.update([placeInFrame(object, sourceMap, point)])
    setSelection([object.id])
    setEditing({ id: object.id, initial: object.text })
  }

  function inspectComment(objectId: string) {
    setPicker(false)
    if (reviewSnapshots[objectId]?.transfer_read_only) {
      sync.setNotice('This artifact review is read-only during or after transfer.')
      return
    }
    if (local && !(reviewSnapshots[objectId]?.local_write ?? localAuthor)) {
      sync.setNotice(authorNotice)
      return
    }
    interruptFollow()
    closeThread()
    setSelection([objectId])
    setOpenPreview(objectId)
    setOpenReview(undefined)
    tour.note()
    setCommentRequest({ id: objectId, nonce: requestId() })
  }

  function addThread(point: Point, object?: CanvasObject) {
    if (object && !sourceMap.has(object.id)) return sync.reportConflict()
    if (object?.kind === 'artifact') return inspectComment(object.id)
    const bounds = object && worldBounds(object, sourceMap)
    const revision = object && (artifactStatuses[object.id]?.revision ?? object.revision)
    openComment({
      key: requestId(), x: point.x - (bounds?.x ?? 0), y: point.y - (bounds?.y ?? 0),
      anchor: object?.id, revision, label: object?.text, selection: object ? [object.id] : [],
    })
  }

  function openComment(target: CommentTarget) {
    if (!board || !canComment || sendingKeys.current.has(target.key)) return
    setPicker(false)
    setAreaPicker(undefined)
    setOpenReview(undefined)
    closeThread()
    const { x, y, selection, region } = target
    const draftSelection = target.keepDraft ? selection : undefined
    const draft = requestDrafts.current.get(target.key) ?? newRequestDraft(selection,
      region ?? (!selection.length ? { x: x - .5, y: y - .5, w: 1, h: 1 } : undefined),
      draftSelection && sync.readDraft(draftSelection))
    updateRequest(target.key, draft)
    sync.editDraft(draftSelection, draft.message, draft.attempt?.attempt)
    setThreadTarget(target)
  }

  const transfer = useCanvasTransfer({ board: id, title: board?.title ?? 'Drawing', session, objects: sourceMap, selection: selected,
    canEdit: canEdit && !focused && !presentation, background: board?.background, organization: board?.organization_id, saving: sync.pending, themeBackground: theme === 'dark' ? '#211e1b' : '#faf9f6', position: () => pointer.current ?? worldPoint({ x: size.w / 2, y: size.h / 2 }, view),
    insert: (items, background) => { sync.update(items, [], true, background); setSelection(items.map(item => item.id)); toolChoice('select') },
    newBoard: imported => {
      const next: CanvasVisit = { id: imported.id, visitId: requestId(), user: visit.user, parents: [] }
      history.pushState({ canvas: next }, '', '/boards/' + imported.id)
      navigate(next)
    } })
  const [linkEditor, setLinkEditor] = useState<{ id: string, value: string }>()
  const [cropEditor, setCropEditor] = useState<CanvasObject>()
  const [activeEmbed, setActiveEmbed] = useState<string>()
  const images = useImages(id, session, canEdit && !focused && !presentation, point => {
    const rect = stage.current?.getBoundingClientRect()
    return worldPoint(point && rect ? { x: point.x - rect.left, y: point.y - rect.top } : { x: size.w / 2, y: size.h / 2 }, view)
  }, items => {
    sync.update(items.map(item => placeInFrame(item, sourceMap)))
    setSelection(items.map(item => item.id))
    toolChoice('select')
  }, transfer.chooseFile)

  // Post and send creates an HTML thread first. Keep its editor through the
  // context check between the thread receipt and the agent request.
  const forwardDraft = request && drafts.get(request.key)
  const handoff = request?.automatic && forwardDraft && !forwardDraft.attempt ? forwardDraft : undefined
  const blocked = handoff && requestReadiness(handoff, sourceMap, artifactStatuses).blocked
  const navigation = useCanvasHistory(visit, navigate, visitViews, board?.title, { camera: view, selection },
    !capture && !shared, sync.pending || images.pending || transfer.pending || (!!handoff && !blocked),
    !sync.online || !!sync.access || !!sync.notice || !!images.error || !!blocked, () => {
      if (editing && document.activeElement instanceof HTMLElement) document.activeElement.blur()
      return sync.hasQueuedEdits()
    })

  const canMovePin = canEdit && !focused && !space && activeTool === 'select'
  const gestures = useCanvasGestures({
    snapSettings: viewSettings, bucketColor: creationStyles.bucket?.style?.background, panWithFinger, camera: view, setCamera, objects: sourceMap, selection: selected, setSelection, tool: activeTool, canEdit, canComment, space,
    addText, addThread, moveThread: sync.moveThread, erase: remove, commit: put => sync.update(put.map(item => sourceMap.has(item.id) ? item : applyCreationStyle(item))), cursor: setCursor,
    interrupt: () => { interruptFollow(); setOpenPreview(undefined) },
    revision: object => artifactStatuses[object]?.revision, conflict: sync.reportConflict, notice: sync.setNotice,
    activate: (object, caret) => activateObject(object, caret),
  })
  const clipboardNotice = useCanvasClipboard({
    board: id, objects: sourceMap, selection: selected, canCopy: !!board && !capture && !focused && !request && !presentation,
    canEdit, position: () => pointer.current ?? worldPoint({ x: size.w / 2, y: size.h / 2 }, view),
    update: sync.update, pasteDrawing: transfer.paste, setSelection: ids => { interruptFollow(); setSelection(ids); toolChoice('select') },
  })
  // Camera and presence changes leave world geometry untouched.
  const { objectDraft } = gestures
  const hasObjectDraft = objectDraft.length > 0
  useEffect(() => {
    // An Alt-drag copy can report readiness before it enters the board.
    if (hasObjectDraft) return
    setReviewSnapshots(previous => retainPreviewState(previous, sourceMap))
    setArtifactStatuses(previous => retainPreviewState(previous, sourceMap))
  }, [hasObjectDraft, sourceMap])
  const overrides = useMemo(() => new Map(objectDraft.map(object => [object.id, object])), [objectDraft])
  const objects = useMemo(() => {
    if (!overrides.size && !editing?.h) return source
    const updated = source.map(object => {
      const draft = overrides.get(object.id)
      // A drag only owns geometry. Keep live text and replies on the object.
      if (draft && line(object)) return { ...object, x: draft.x, y: draft.y, w: draft.w, h: draft.h,
        points: draft.points, fixed_segments: draft.fixed_segments, bend: draft.bend, from: draft.from, to: draft.to, from_port: draft.from_port, to_port: draft.to_port, frame: draft.frame,
        angle: draft.angle, flip_x: draft.flip_x, flip_y: draft.flip_y,
        style: gestures.labelDragging ? { ...object.style, label_position: draft.style?.label_position } :
          draft.bend !== object.bend ? { ...object.style, route: draft.style?.route } : object.style }
      if (draft) return { ...object, x: draft.x, y: draft.y, w: draft.w, h: draft.h, angle: draft.angle, points: draft.points, pie: draft.pie }
      // Grow the object being edited while its text needs more room.
      return editing?.h && editing.id === object.id ? { ...object, h: editing.h } : object
    })
    return [...updated, ...objectDraft.filter(object => !sourceMap.has(object.id))]
  }, [source, sourceMap, overrides, objectDraft, editing, gestures.labelDragging])
  const byId = useMemo(() => objects === source ? sourceMap : new Map(objects.map(object => [object.id, object])),
    [objects, source, sourceMap])
  const layers = useLayers(objects)
  const artifacts = objects.filter(object => object.kind === 'artifact')
  function startPresentation() {
    const selectedArtifact = selected.length === 1 && sourceMap.get(selected[0]!)?.kind === 'artifact' ? selected[0] : undefined
    const selectedFrame = selected.length === 1 && sourceMap.get(selected[0]!)
    const frame = selectedFrame && slideContainer(selectedFrame, sourceMap)
    const initial = selectedFrame && selectedFrame.kind === 'artifact' ? selectedArtifact :
      frame && !frame.slide_skip && !frame.slide_template ? frame.id : orderedSlides(source)[0]?.id ?? orderedSlides(source, true)[0]?.id ?? presentationGraph(source).start
    if (!initial) return
    setFollowPresenter(undefined)
    setFramePresentation(sourceMap.get(initial)?.kind === 'frame')
    setPresentation(initial)
    setSpace(false)
    gestures.reset()
  }

  function addSlide() {
    if (!canEdit || source.length >= MAX_BOARD_OBJECTS || orderedSlides(source).length >= 512) return
    const slides = orderedSlides(source, true)
    const last = [...source].filter(item => item.kind === 'frame').sort((a, b) => a.x + a.w - b.x - b.w).at(-1)
    const point = worldPoint({ x: size.w / 2, y: size.h / 2 }, view)
    const slide: CanvasObject = { id: requestId(), kind: 'frame', text: 'Slide ' + (slides.length + 1),
      x: last ? last.x + last.w + 96 : point.x - 480, y: last?.y ?? point.y - 270,
      w: 960, h: 540, slide_order: slides.length, slide_no_download: slides.some(item => item.slide_no_download) || undefined }
    sync.update([...slides.map((item, slide_order) => ({ ...item, slide_order })), slide])
    setSelection([slide.id])
    interruptFollow()
    setCamera(fitWorkspace([slide], stage.current, size.w, size.h))
  }

  const startLinkedPresentation = useEffectEvent(() => {
    const requested = params.get('slide')
    const slide = requested && sourceMap.get(requested)
    if (slide && slide.kind === 'frame' && !slide.slide_skip && !slide.slide_template) {
      setFramePresentation(true)
      setPresentation(slide.id)
    }
  })
  useEffect(() => {
    if (!board || capture || openedInitial.current) return
    openedInitial.current = true
    startLinkedPresentation()
  }, [board])

  function exitPresentation() {
    setFollowPresenter(undefined)
    requestJoin()
    raiseHand(false)
    updateLaser()
    setPresentation(undefined)
    requestAnimationFrame(() => {
      if (presentButton.current?.getClientRects().length) presentButton.current.focus({ preventScroll: true })
      else stage.current?.focus({ preventScroll: true })
    })
  }

  useLayoutEffect(() => {
    if (presentation && !board) setPresentation(undefined)
  }, [presentation, board])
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
  const threadObjects = objects.filter(object => object.kind === 'thread')
  const openThread = threadId && sourceMap.get(threadId) || undefined
  const firstMessage = openThread?.messages?.[0]
  const postKey = openThread ? JSON.stringify(['reply', openThread.id, openThread.anchor, firstMessage?.id ?? firstMessage?.text]) : threadTarget?.key
  useLayoutEffect(() => { activePost.current = postKey }, [postKey])

  const threadNumber = openThread ? threadObjects.findIndex(item => item.id === openThread.id) + 1 : undefined

  const staleRevision = useCallback((object: CanvasObject) => {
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
  }, [artifactStatuses, byId])

  function fit() {
    interruptFollow()
    const bounds = source.flatMap(object => clippedBounds(object, sourceMap) ?? [])
    setCamera(fitWorkspace(bounds, stage.current, size.w, size.h))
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
    if (!openPreview || sourceMap.get(openPreview)?.kind === 'artifact') return
    setOpenPreview(undefined)
    setFocus(undefined)
    focusOpener.current = null
  }, [openPreview, sourceMap])

  useLayoutEffect(() => {
    if (focused) exitFocusButton.current?.focus({ preventScroll: true })
  }, [focused])

  const fitInitial = useEffectEvent(fit)
  useLayoutEffect(() => {
    if (capture || !board || !size.w || !dockReady || fitsOnLoad.current) return
    fitsOnLoad.current = true
    fitInitial()
  }, [board, size.w, dockReady])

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
  // Keep distant frames mounted for focus and navigation. Their labels and
  // hit targets only need screen sizing near the viewport. Allow room for
  // the title above each frame at both the current scale and the idle scale.
  const margin = 64 * Math.max(1, 1 / view.zoom)
  const frameViewport = { x: view.x - margin, y: view.y - margin,
    w: captureBounds.w + 2 * margin, h: captureBounds.h + 2 * margin }
  // Keep all objects in the world map for binding, selection, framing and fit.
  // For large boards render only marks whose world bounds approach the viewport.
  const largeBoard = objects.length >= 256
  const nativeBounds = useMemo(() => {
    if (!largeBoard) return
    return new Map(objects.filter(object => !['artifact', 'canvas', 'embed', 'thread'].includes(object.kind))
      .map(object => [object.id, clippedBounds(object, byId)]))
  }, [largeBoard, objects, byId])
  const displayed = useMemo(() => {
    if (clean) return objects.filter(object => object.kind === 'artifact' || object.kind === 'image')
    if (!nativeBounds) return objects
    return objects.filter(object => {
      // Always retain active drafts, including text editors that need focus.
      if (overrides.has(object.id) || editing?.id === object.id || !nativeBounds.has(object.id)) return true
      const bounds = nativeBounds.get(object.id)
      return bounds && intersects(bounds, frameViewport)
    })
  }, [objects, nativeBounds, overrides, editing?.id, frameViewport.x, frameViewport.y, frameViewport.w, frameViewport.h])

  function frameScale(object: CanvasObject) {
    return capture || editing?.id === object.id || selected.includes(object.id) || intersects(object, frameViewport) ? view.zoom : 1
  }

  function frameFor(object: CanvasObject) {
    if (!capture && (openPreview === object.id || openReview?.artifact === object.id || editing?.id === object.id || overrides.has(object.id))) return
    return clippingFrame(object, byId)
  }
  function clipFor(object: CanvasObject) {
    return frameClipPath(worldBounds(object, byId), frameFor(object), object)
  }
  function inViewport(object: CanvasObject) {
    const bounds = overrides.has(object.id) ? worldBounds(object, byId) : clippedBounds(object, byId)
    return bounds && intersects(bounds, captureBounds)
  }
  const visibleCanvases = focused || !size.w || !size.h ? [] : objects.filter(object => object.kind === 'canvas' && inViewport(object))
  const visibleArtifacts = capture ? artifacts.filter(inViewport) : artifacts
  const artifactLayouts = visibleArtifacts.map(object => {
    const bounds = worldBounds(object, byId)
    const clipped = clipFor(object) ? clippedBounds(object, byId) ?? null : undefined
    return { object, bounds, clipped, frame: clippingFrame(object, byId) }
  })
  const artifactSurfaces = artifactLayouts.flatMap(({ bounds, clipped }) => {
    const visible = clipped === undefined ? bounds : clipped
    return visible && intersects(visible, captureBounds) ? [visible] : []
  })
  const imagesInView = objects.filter(object => object.kind === 'image')
  const visibleImages = imagesInView.filter(object => capture ? inViewport(object) :
    imagesInView.length < 32 || intersects(visibleBounds(object, byId), frameViewport))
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
    setCamera(previous => zoomAt(previous, factor, point))
  }

  const wheel = useEffectEvent((event: WheelEvent) => {
    if (capture || presentation || !(event.target instanceof Element) || event.target.closest('[data-ui]')) return
    const element = stage.current
    if (!element) return
    event.preventDefault()
    const bounds = element.getBoundingClientRect()
    const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1
    if (!event.ctrlKey && !event.metaKey && (viewSettings.wheel === 'pan' || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) {
      interruptFollow()
      const dx = event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX
      const dy = event.shiftKey ? 0 : event.deltaY
      setCamera(previous => ({ ...previous, x: previous.x + dx * multiplier / previous.zoom, y: previous.y + dy * multiplier / previous.zoom }))
    } else {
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
    if (!canEdit || !selected.length || gestures.duplicateVertices()) return
    const copy = duplicateSelection(selected, sourceMap)
    sync.update(copy.objects)
    setSelection(copy.selection)
  }

  function remove(ids = selected) {
    if (!canEdit) return
    const patch = deletionChanges(ids, sourceMap)
    if (shared && removesLastPlacement(patch.remove, sourceMap)) {
      sync.setNotice('Keep at least one card for each artifact and linked canvas.')
      return
    }
    if (patch.remove.length) sync.update(patch.put, patch.remove)
    setSelection([])
  }

  function zoomSelection() {
    interruptFollow()
    setCamera(fitWorkspace(selected.map(id => clippedBounds(byId.get(id)!, byId) ?? visibleBounds(byId.get(id)!, byId)), stage.current, size.w, size.h))
  }

  function revealObject(id: string) {
    const object = sourceMap.get(id)
    if (!object) return
    const bounds = clippedBounds(object, sourceMap) ?? visibleBounds(object, sourceMap)
    setSelection([id])
    interruptFollow()
    setCamera(fitWorkspace([bounds], stage.current, size.w, size.h))
    setTool('select')
  }

  function followDirectionalLink(key: string) {
    const id = selected[0]
    const node = id && sourceMap.get(id)
    if (!node) return
    const direction = key === 'ARROWLEFT' ? 'left' : key === 'ARROWRIGHT' ? 'right' : key === 'ARROWUP' ? 'up' : 'down'
    const next = flowchartNext(node, direction, sourceMap)
    if (next) revealObject(next)
  }

  function closeInspector() {
    setInspector(undefined)
    restoreRequestFocus(inspectorOpener.current)
  }
  function openInspector(section: 'style' | 'arrange', opener?: HTMLElement) {
    if (!inspector) inspectorOpener.current = opener
    setViewPanel(undefined)
    setCreationInspector(!selected.length && !!creationObject)
    setInspector(section)
  }
  function openViewPanel(panel: typeof viewPanel, opener?: HTMLElement) {
    if (viewPanel === panel) { closeViewPanel(); return }
    viewPanelOpener.current = opener
    setInspector(undefined)
    setViewPanel(panel)
  }
  function closeViewPanel() {
    setViewPanel(undefined)
    restoreRequestFocus(viewPanelOpener.current)
  }
  function toggleViewMode() {
    setViewOnly(value => !value)
    toolChoice('select')
    setEditing(undefined)
    setThreads(false)
    closeThread()
    setPicker(false)
    setRequest(undefined)
    setAreaPicker(undefined)
  }
  function toggleZen() {
    setZen(value => !value)
    setInspector(undefined)
    setViewPanel(undefined)
    setPicker(false)
    setThreads(false)
    closeThread()
    stage.current?.focus({ preventScroll: true })
  }
  function openContext(point: Point, object?: string) {
    if (!board || focused || zen) return
    if (object && !selected.includes(object)) setSelection([object])
    else if (!object) setSelection([])
    setContextMenu(point)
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
    const current = sourceMap.get(object.id) ?? object
    const h = editing.h ?? current.h
    if (current.text === editing.initial || text === current.text) {
      if (text !== current.text || h !== current.h) sync.update([{ ...current, text: text || (shapeLabel(current) ? undefined : text), h }])
    } else { sync.reportConflict(); sync.recover(text) }
  }

  // Fit the edited object to its text. Text hugs its content, notes and shapes only grow.
  function fitText(object: CanvasObject, content: number) {
    const original = sourceMap.get(object.id)
    if (!original || line(original) || original.style?.auto_resize === false) return
    const needed = Math.ceil(shapeLabel(original) ? shapeHeight(original, content) : content)
    const h = original.kind === 'text' ? Math.max(40, needed) : Math.max(original.h, needed)
    setEditing(current => current?.id !== object.id || (current.h ?? original.h) === h ? current : { ...current, h })
  }

  function closeThreadTarget() {
    if (threadTarget) {
      const draft = requestDrafts.current.get(threadTarget.key)
      const attempt = draft?.attempt?.attempt
      if (draft?.message) {
        if (attempt && (sendingKeys.current.has(threadTarget.key) || !threadTarget.keepDraft)) {
          sync.parkPin(attempt, draft.message, threadTarget.keepDraft ? threadTarget.selection : undefined)
          if (!sendingKeys.current.has(threadTarget.key)) {
            sync.checkPin(attempt)
            sync.refresh()
          }
        } else if (!threadTarget.keepDraft && draft.message.trim()) sync.recover(draft.message)
        if (!threadTarget.keepDraft) sync.editDraft(undefined, '')
      }
      if (!threadTarget.keepDraft && !sendingKeys.current.has(threadTarget.key)) updateRequest(threadTarget.key)
    }
    setThreadTarget(undefined)
  }

  function closeThread() {
    closeThreadTarget()
    setRequest(undefined)
    setThreadId(undefined)
  }

  function showThread(thread: CanvasObject, reveal = false) {
    setPicker(false)
    setAreaPicker(undefined)
    closeThreadTarget()
    if (request?.source.type !== 'canvas-thread' || drafts.get(request.key)?.context.selection[0] !== thread.id) setRequest(undefined)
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
      setCamera({ x: bounds.x + (bounds.w - size.w / zoom) / 2, y: bounds.y - 52 / zoom, zoom })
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
      if (!opener?.()) stage.current?.focus({ preventScroll: true })
    })
  }

  const editObject = useCallback((object: CanvasObject, caret?: number) => {
    setSelection([object.id])
    setEditing({ id: object.id, initial: object.text, caret })
  }, [])

  function activateObject(object: CanvasObject, caret?: number) {
    if (canEdit && !object.locked && (object.kind === 'note' || object.kind === 'text' || object.kind === 'frame' || shapeLabel(object))) {
      editObject(object, caret)
    }
    if (object.kind === 'artifact') setOpenPreview(current => current === object.id ? undefined : object.id)
    if (object.kind === 'canvas' && object.board && !shared && !capture) navigation.open(object.board)
    if (object.kind === 'embed') setActiveEmbed(object.id)
    if (object.kind === 'thread') showThread(object)
  }

  function editSelected() {
    const object = selected.length === 1 && sourceMap.get(selected[0]!)
    if (object) activateObject(object)
  }

  const key = useEffectEvent((event: KeyboardEvent) => {
    if (capture || presentation || event.isComposing || event.defaultPrevented || event.target instanceof HTMLElement &&
      (event.target.closest('dialog, [role="dialog"], [role="menu"], [data-agent-panel]') || event.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName))) return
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
      if (viewPanel) { event.preventDefault(); closeViewPanel(); return }
      if (zen) { event.preventDefault(); setZen(false); return }
      if (contextMenu || inspector) {
        setContextMenu(undefined)
        closeInspector()
        event.preventDefault()
        return
      }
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
    } else if (!event.altKey && pressed === 'ENTER' && event.target === stage.current) {
      if (!gestures.finalizeLine() && !command) editSelected()
    } else if (event.altKey && !command && pressed.startsWith('ARROW') && selected.length === 1) followDirectionalLink(pressed)
    else if (!command && !event.altKey && pressed.startsWith('ARROW') && canEdit && selected.length) nudge(pressed, event.shiftKey ? 10 : 1)
    else if (!command && canEdit && (pressed === 'DELETE' || pressed === 'BACKSPACE') && gestures.deleteVertices()) { /* The selected vertices were removed. */ }
    else {
      const choice = commandForKey(event, viewSettings.keymap)
      if (!choice || !controls.enabled(choice)) return
      if (isTool(choice) && event.repeat) return
      if (choice === 'arrow' && activeTool === 'arrow' && pressed === 'A' && !command) {
        const routes = ['straight', 'curved', 'elbow'] as const
        const route = routes[(routes.indexOf(creationStyles.arrow?.style?.route ?? 'straight') + 1) % routes.length]!
        setCreationStyles(current => ({ ...current, arrow: { ...current.arrow, style: { ...current.arrow?.style, route } } }))
        sync.setNotice('Arrow route: ' + (route === 'elbow' ? 'orthogonal' : route) + '.')
        event.preventDefault()
        return
      }
      controls.run(choice, !isTool(choice) && event.target instanceof HTMLElement ? event.target : undefined)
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

  function attach(choice: CardChoice) {
    const center = worldPoint({ x: size.w / 2, y: size.h / 2 }, view)
    const w = 480
    const h = choice.kind === 'canvas' ? 340 : 296
    const bounds = { x: center.x - w / 2, y: center.y - h / 2, w, h }
    for (const object of objects) {
      if (object.kind !== 'artifact' && object.kind !== 'canvas') continue
      const other = worldBounds(object, byId)
      if (intersects(bounds, other)) bounds.x = other.x + other.w + 76
    }
    const object: CanvasObject = choice.kind === 'canvas'
      ? { id: requestId(), ...bounds, kind: choice.kind, board: choice.board }
      : { id: requestId(), ...bounds, kind: choice.kind, review: choice.review, text: choice.title }
    sync.update([placeInFrame(object, sourceMap)])
    setSelection([object.id])
    setPicker(false)
    setCamera({ ...view, x: bounds.x + (w - size.w / view.zoom) / 2 })
    setFollow(undefined)
  }

  function commentOnSelection(opener?: HTMLElement) {
    gestures.reset()
    const selection = [...selected].sort()
    const key = JSON.stringify(['selection', selection])
    const items = selection.map(id => byId.get(id)!)
    const item = items.length === 1 ? items[0] : undefined
    if (item?.kind === 'thread') {
      showThread(item)
      return
    }
    const bounds = items.flatMap(object => clippedBounds(object, byId) ?? [])
    if (!bounds.length) return sync.setNotice('Select a visible object to comment.')
    if (item) {
      const visible = bounds[0]!
      const world = worldBounds(item, byId)
      openComment({ key, selection, opener, keepDraft: true,
        x: visible.x + (item.kind === 'canvas' ? visible.w / 2 : visible.w - Math.min(12, visible.w / 2)) - world.x,
        y: visible.y + Math.min(12, visible.h / 2) - world.y, anchor: item.id,
        revision: artifactStatuses[item.id]?.revision ?? item.revision,
        label: item.text || (item.kind === 'artifact' ? 'HTML artifact' : item.kind === 'canvas' ? 'Canvas' : undefined) })
    } else {
      const left = Math.min(...bounds.map(box => box.x))
      const top = Math.min(...bounds.map(box => box.y))
      const right = Math.max(...bounds.map(box => box.x + box.w))
      const bottom = Math.max(...bounds.map(box => box.y + box.h))
      openComment({ key, selection, opener, keepDraft: true,
        x: (left + right) / 2, y: (top + bottom) / 2, label: selection.length + ' objects' })
    }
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
      sync.editDraft(draftTarget, '')
      setThreadTarget(undefined)
      setThreadId(thread.id)
      tour.note()
    }
    if (postKey) updateRequest(postKey)
  }

  // Let the compositor reuse tiles during a gesture, then rasterize at
  // the settled scale so text and fine strokes stay sharp.
  useLayoutEffect(() => {
    const element = stage.current
    if (capture || !element) return
    if (element.dataset.navigating === undefined) element.dataset.navigating = ''
    const timer = window.setTimeout(() => delete element.dataset.navigating, 160)
    return () => clearTimeout(timer)
  }, [view.x, view.y, view.zoom])

  const gridStep = viewSettings.gridSize * view.zoom * Math.max(1, 2 ** Math.ceil(Math.log2(.6 / view.zoom)))
  const style = {
    backgroundSize: `${gridStep}px ${gridStep}px`,
    backgroundPosition: `${-view.x * view.zoom % gridStep}px ${-view.y * view.zoom % gridStep}px`,
    backgroundImage: !capture && !viewSettings.grid ? 'none' : undefined,
    backgroundColor: board?.background || undefined,
  }
  const status = sync.access || (sync.pendingDrawing && sync.drawingStorageFailed ? 'Drawing edits could not be stored for reload. Keep this tab open.' : '') ||
    (!sync.online ? sync.pendingDrawing ? 'Offline · drawing edits waiting to sync' : 'Reconnecting…' : '') || sync.notice || clipboardNotice ||
    (navigation.waiting ? 'Saving before opening canvas…' : sync.pending ? 'Saving…' : local && !localAuthor && board?.objects.some(object => object.kind === 'artifact') ? authorNotice : '')
  const agentReceipts = useAgentReceipts(board, !capture && (
    threads && inboxFilters.agentsOnly || !!openThread || !!openReview
  ), agentStatus)
  const selectedNote = selected.length === 1 ? byId.get(selected[0]!) : undefined
  const selectedLabels = selected.flatMap(id => {
    const object = byId.get(id)
    return object && shapeLabel(object) && object.text && editing?.id !== id ? [object] : []
  })
  const nonThreadSelection = selected.some(id => byId.get(id)?.kind !== 'thread')
  function openArea(opener?: HTMLElement) {
    interruptFollow()
    setOpenPreview(undefined)
    setOpenReview(undefined)
    setPicker(false)
    closeThread()
    gestures.reset()
    setAreaPicker(opener ?? stage.current ?? undefined)
  }

  function togglePicker() { setPicker(!picker); setOpenPreview(undefined) }
  function toggleThreads() { setPicker(false); setOpenReview(undefined); setThreads(!threads || picker); closeThread() }

  function revealLinkedObject(target: string) {
    const object = sourceMap.get(target)
    if (!object) { sync.setNotice('The linked object is unavailable.'); return }
    const bounds = clippedBounds(object, sourceMap) ?? visibleBounds(object, sourceMap)
    interruptFollow(); setSelection([target]); setCamera(fitCamera([bounds], size.w, size.h)); setTool('select')
  }
  const openedObjectLink = useRef(false)
  useEffect(() => {
    const target = params.get('object')
    if (!board || !size.w || !target || openedObjectLink.current || capture) return
    openedObjectLink.current = true; revealLinkedObject(target)
  }, [board, size.w, size.h])
  function followObjectLink() {
    const link = sourceMap.get(selected[0]!)?.link
    if (!link) return
    if (link.startsWith('#')) revealLinkedObject(link.slice(1))
    else { const url = portableLink(safeWebAddress(link)); if (url) window.open(url, '_blank', 'noopener,noreferrer') }
  }
  async function copyObjectLink() {
    if (!selected[0]) return
    const url = new URL(location.pathname, location.origin); url.searchParams.set('object', selected[0])
    try { await navigator.clipboard.writeText(url.href); sync.setNotice('Object link copied.') }
    catch { sync.setNotice('Clipboard is unavailable. Use the object link in the address bar.'); history.replaceState(null, '', url) }
  }
  async function copyHtmlSource() {
    const review = selectedObject?.review
    if (!review || shared || !localAuthor) return
    try {
      const path = local ? '/api/boards/' + encodeURIComponent(id) + '/reviews/' + encodeURIComponent(review) + '/export' : '/api/reviews/' + encodeURIComponent(review) + '/export'
      const response = await fetch(path, { ...(local && { method: 'POST', headers: boardReviewHeaders(id, review) }), signal: AbortSignal.timeout(15000) })
      if (!response.ok) throw Error()
      await navigator.clipboard.writeText(await response.text())
      sync.setNotice('HTML source copied.')
    } catch { sync.setNotice('Could not copy HTML source. Check your access and clipboard permissions.') }
  }
  const [copiedAppearance, setCopiedAppearance] = useState<Appearance>()
  const selectedObject = selected.length === 1 ? sourceMap.get(selected[0]!) : undefined
  function addFlowNode(direction: 'left' | 'right' | 'up' | 'down') {
    if (!selectedObject) return
    const next = flowchartSibling(selectedObject, direction, sourceMap)
    if (!next) { sync.setNotice('No space for a new flowchart node.'); return }
    sync.update(next.objects); setSelection(next.selection); setTool('select')
  }
  function frameChildren(detach = false) {
    if (selectedObject?.kind !== 'frame') return
    const children = source.filter(item => item.frame === selectedObject.id)
    if (detach) sync.update(children.map(item => ({ ...item, frame: undefined, x: item.x + selectedObject.x, y: item.y + selectedObject.y })))
    setSelection(children.map(item => item.id))
  }
  function openGeneration(wireframe: boolean, opener?: HTMLElement) {
    if (!board || !canComment) return
    const selection = selected.filter(id => sourceMap.get(id)?.kind !== 'thread')
    const items = selection.map(id => sourceMap.get(id)!)
    const bounds = items.flatMap(item => clippedBounds(item, sourceMap) ?? [])
    if (selection.length && !bounds.length) return sync.setNotice('Select a visible object to generate from.')
    const anchor = items.length === 1 ? items[0] : undefined
    const contextBounds = bounds.length ? sceneBounds(bounds) : { x: view.x, y: view.y, w: size.w / view.zoom, h: size.h / view.zoom }
    const origin = anchor ? worldBounds(anchor, sourceMap) : { x: 0, y: 0 }
    const point = { x: contextBounds.x + contextBounds.w / 2 - origin.x, y: contextBounds.y + contextBounds.h / 2 - origin.y }
    const region = selection.length ? undefined : contextBounds
    const key = requestId()
    const message = wireframe ? 'Create an interactive HTML artifact from this wireframe. Add the result to this canvas. Requirements: ' : 'Create an editable diagram on this canvas. Use native shapes, labels, and arrows. Describe the flow: '
    updateRequest(key, { ...newRequestDraft(selection, region, message), sendToAgent: true })
    openComment({ key, ...point, anchor: anchor?.id, revision: anchor && (artifactStatuses[anchor.id]?.revision ?? anchor.revision), selection, region, label: wireframe ? 'Turn wireframe into HTML' : 'Generate diagram', opener })
  }
  const editableSelection = selected.some(id => { const item = sourceMap.get(id); return item && !item.locked && item.kind !== 'thread' })
  const arrangableCount = arrangementCount(selected, sourceMap)
  const textBinding = selected.length === 2 ? bindTextToShape(selected.flatMap(id => sourceMap.get(id) ?? []), sourceMap) : undefined
  const available: Partial<Record<Command, boolean>> = {
    closePath: !!selectedObject && !selectedObject.locked && selectedObject.kind === 'line' && !selectedObject.closed && (selectedObject.points?.length ?? 0) >= 3,
    openPath: !!selectedObject && !selectedObject.locked && selectedObject.kind === 'line' && !!selectedObject.closed && selectedObject.color !== 'transparent',
    bindText: !!textBinding,
    unbindText: !!selectedObject && !selectedObject.locked && !!selectedObject.text && (isGeometric(selectedObject) || line(selectedObject)),
    unlockAll: source.some(item => item.kind !== 'thread' && item.locked),
    lockAll: source.some(item => item.kind !== 'thread' && !item.locked),
    toggleLock: nonThreadSelection, flipHorizontal: editableSelection, flipVertical: editableSelection,
    sendBackward: editableSelection, bringForward: editableSelection, sendBack: editableSelection, bringFront: editableSelection,
    alignLeft: arrangableCount > 1, alignRight: arrangableCount > 1, alignTop: arrangableCount > 1, alignBottom: arrangableCount > 1,
    distributeHorizontal: arrangableCount > 2, distributeVertical: arrangableCount > 2,
    wrapText: !!selectedObject && !selectedObject.locked && (selectedObject.kind === 'text' || isGeometric(selectedObject) && !!selectedObject.text),
    autoResizeText: editableSelection && selected.some(id => !!sourceMap.get(id)?.text || sourceMap.get(id)?.kind === 'text'),
    cropImage: selectedObject?.kind === 'image' && !selectedObject.locked,
    artifact: !shared,
    copyHtml: selectedObject?.kind === 'artifact' && !!selectedObject.review && !shared && localAuthor,
    copyStyle: !!selectedObject && !['artifact', 'canvas', 'thread', 'frame'].includes(selectedObject.kind),
    pasteStyle: !!copiedAppearance && nonThreadSelection,
    flowLeft: !!selectedObject && isGeometric(selectedObject) && !selectedObject.locked,
    flowRight: !!selectedObject && isGeometric(selectedObject) && !selectedObject.locked,
    flowUp: !!selectedObject && isGeometric(selectedObject) && !selectedObject.locked,
    flowDown: !!selectedObject && isGeometric(selectedObject) && !selectedObject.locked,
    addSlide: source.length < MAX_BOARD_OBJECTS && orderedSlides(source).length < 512,
    selectFrameContents: selectedObject?.kind === 'frame', releaseFrameContents: selectedObject?.kind === 'frame',
    generateDiagram: localAuthor, wireframeToCode: localAuthor && nonThreadSelection,
    copyObjectLink: selected.length === 1,
    followLink: selected.length === 1 && !!sourceMap.get(selected[0]!)?.link,
    objectLink: selected.length === 1 && byId.get(selected[0]!)?.kind !== 'thread',
    image: !images.pending,
    undo: !!sync.history.undo,
    redo: !!sync.history.redo,
    duplicate: nonThreadSelection,
    delete: !!selected.length,
    clearDrawing: source.some(item => !item.locked && !['artifact', 'canvas', 'thread', 'connection'].includes(item.kind)),
    group: canGroupSelection(selected, byId),
    ungroup: selected.some(id => byId.get(id)?.group),
    wrap: canWrap(selected, byId),
    rename: selectedNote?.kind === 'frame',
    selectAll: !!board,
    zoomSelection: !!selected.length,
    commentSelection: !!selected.length,
    finger: matchMedia('(any-pointer: coarse)').matches,
    styleNext: !!creationObject,
    style: selected.some(id => !['canvas', 'frame', 'thread', 'embed'].includes(byId.get(id)!.kind)) || !!creationObject,
    arrange: nonThreadSelection,
    viewMode: board?.role !== 'viewer',
  }
  const actions: Record<Exclude<Command, Tool>, (opener?: HTMLElement) => void> = {
    cropImage: () => { if (selectedObject?.kind === 'image') setCropEditor(selectedObject) },
    artifact: togglePicker, image: images.choose,
    copyHtml: () => { void copyHtmlSource() },
    copyStyle: () => { if (selectedObject) { setCopiedAppearance(copyAppearance(selectedObject)); sync.setNotice('Style copied.') } },
    pasteStyle: () => { if (copiedAppearance) sync.update(selected.flatMap(id => { const item = sourceMap.get(id); return item ? [pasteAppearance(item, copiedAppearance)] : [] })) },
    flowLeft: () => addFlowNode('left'), flowRight: () => addFlowNode('right'), flowUp: () => addFlowNode('up'), flowDown: () => addFlowNode('down'),
    toggleLock: () => { const items = selected.flatMap(id => sourceMap.get(id) ?? []).filter(item => item.kind !== 'thread'); sync.update(items.map(item => ({ ...item, locked: !items.every(entry => entry.locked) }))) },
    flipHorizontal: () => sync.update(flipObjects(selected, sourceMap, 'x')), flipVertical: () => sync.update(flipObjects(selected, sourceMap, 'y')),
    sendBackward: () => sync.update(reorderLayers(selected, sourceMap, 'lower')), bringForward: () => sync.update(reorderLayers(selected, sourceMap, 'raise')),
    sendBack: () => sync.update(reorderLayers(selected, sourceMap, 'back')), bringFront: () => sync.update(reorderLayers(selected, sourceMap, 'front')),
    alignLeft: () => sync.update(alignObjects(selected, sourceMap, 'x', 0)), alignRight: () => sync.update(alignObjects(selected, sourceMap, 'x', 1)),
    alignTop: () => sync.update(alignObjects(selected, sourceMap, 'y', 0)), alignBottom: () => sync.update(alignObjects(selected, sourceMap, 'y', 1)),
    distributeHorizontal: () => sync.update(distributeObjects(selected, sourceMap, 'x')), distributeVertical: () => sync.update(distributeObjects(selected, sourceMap, 'y')),
    closePath: () => { if (selectedObject) sync.update([{ ...selectedObject, closed: true }]) },
    openPath: () => { if (selectedObject) sync.update([{ ...selectedObject, closed: undefined }]) },
    bindText: () => { if (textBinding) { sync.update(textBinding.put, textBinding.remove); setSelection(textBinding.selection) } },
    unbindText: () => { if (selectedObject) { const patch = unbindShapeText(selectedObject, sourceMap); if (patch) { sync.update(patch.put); setSelection(patch.selection) } } },
    unlockAll: () => sync.update(source.filter(item => item.kind !== 'thread' && item.locked).map(item => ({ ...item, locked: false }))),
    lockAll: () => sync.update(source.filter(item => item.kind !== 'thread' && !item.locked).map(item => ({ ...item, locked: true }))),
    wrapText: () => { if (selectedObject) sync.update([selectedObject.kind === 'text' ? wrapText(selectedObject, 'rect') : unwrapText(selectedObject)]) },
    autoResizeText: () => { const items = selected.flatMap(id => sourceMap.get(id) ?? []).filter(item => !item.locked && (item.kind === 'text' || !!item.text)); sync.update(items.map(item => ({ ...item, style: { ...item.style, auto_resize: !items.every(entry => entry.style?.auto_resize !== false) } }))) },
    addSlide, selectFrameContents: () => frameChildren(), releaseFrameContents: () => frameChildren(true),
    generateDiagram: opener => openGeneration(false, opener), wireframeToCode: opener => openGeneration(true, opener),
    importDrawing: opener => transfer.open('import', opener), exportDrawing: opener => transfer.open('export', opener),
    library: opener => transfer.open('library', opener), mermaid: opener => transfer.open('mermaid', opener),
    chart: opener => transfer.open('chart', opener), embed: opener => transfer.open('embed', opener), pastePlain: opener => { void transfer.pastePlain(opener) },
    followLink: followObjectLink, copyObjectLink: () => { void copyObjectLink() },
    objectLink: () => { const object = byId.get(selected[0]!) as (CanvasObject & { link?: string }) | undefined; if (object) setLinkEditor({ id: object.id, value: object.link ?? '' }) },
    undo: () => sync.travel('undo'), redo: () => sync.travel('redo'),
    duplicate, delete: () => remove(), clearDrawing: () => setClearDrawing(true), group: () => group(), ungroup: () => group(true), wrap, rename: editSelected,
    selectAll: () => setSelection(source.map(object => object.id)), zoomSelection, fit,
    zoomIn: () => zoom(1.25), zoomOut: () => zoom(.8), threads: toggleThreads,
    commentSelection: commentOnSelection, commentArea: openArea,
    finger: () => setPanWithFinger(value => !value),
    style: opener => openInspector('style', opener), styleNext: opener => { openInspector('style', opener); setCreationInspector(true) }, arrange: opener => openInspector('arrange', opener),
    palette: opener => setPalette({ opener }), shortcuts: opener => setPalette({ opener, help: true }),
    search: opener => openViewPanel('search', opener), objects: opener => openViewPanel('objects', opener),
    preferences: opener => openViewPanel('preferences', opener),
    minimap: () => setMinimap(value => !value), grid: () => updateViewSettings({ grid: !viewSettings.grid }),
    snap: () => updateViewSettings({ snap: !viewSettings.snap }), zen: toggleZen, viewMode: toggleViewMode,
    resetZoom: () => zoom(1 / view.zoom), zoom25: () => zoom(.25 / view.zoom), zoom50: () => zoom(.5 / view.zoom),
    zoom200: () => zoom(2 / view.zoom), zoom400: () => zoom(4 / view.zoom), zoom3000: () => zoom(30 / view.zoom),
  }
  const controls: CommandControls = {
    enabled: id => !!board && permitted(id, canEdit, canComment) && available[id] !== false,
    run: (id, opener) => {
      if (!controls.enabled(id)) return
      setContextMenu(undefined)
      if (isTool(id)) toolChoice(id)
      else actions[id](opener)
    },
    pressed: id => isTool(id) ? id === activeTool : id === 'finger' ? panWithFinger :
      id === 'styleNext' ? inspector === 'style' && creationInspector : id === 'style' || id === 'arrange' ? inspector === id && !creationInspector : id === 'minimap' ? minimap :
      id === 'grid' ? viewSettings.grid : id === 'snap' ? viewSettings.snap : id === 'viewMode' ? viewOnly :
      id === 'threads' ? threads && !picker : id === 'resetZoom' ? view.zoom === 1 : id === 'zoom25' ? view.zoom === .25 :
      id === 'zoom50' ? view.zoom === .5 : id === 'zoom200' ? view.zoom === 2 : id === 'zoom400' ? view.zoom === 4 : id === 'zoom3000' ? view.zoom === 30 :
      id === 'zen' ? zen : id === 'preferences' || id === 'search' || id === 'objects' ? viewPanel === id : undefined,
  }
  useEffect(() => {
    if ((!selected.length && !creationObject) || !canEdit || focused || picker || threads || threadTarget || openReview) setInspector(undefined)
    if (focused || picker || threads || threadTarget || openReview) setViewPanel(undefined)
  }, [selected.length, canEdit, focused, picker, threads, threadTarget, openReview])
  useEffect(() => {
    if (!contextMenu) return
    const close = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest('.canvas-context-menu'))) setContextMenu(undefined)
    }
    document.querySelector<HTMLButtonElement>('.canvas-context-menu button:not(:disabled)')?.focus()
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [contextMenu])

  const receipt = agentStatus && <RequestNotice status={agentStatus.status} />
  const requestEditor = board && canComment && request && forwardDraft && <AgentRequest key={request.key} board={board} session={session}
    author={name} draft={forwardDraft} update={draft => updateRequest(request.key, typeof draft === 'function'
      ? draft(requestDrafts.current.get(request.key) ?? forwardDraft) : draft)}
    objects={byId} previews={artifactStatuses} pending={sync.pending || !!gestures.objectDraft.length} people={collaborators}
    onClose={() => closeRequest(request)} onSent={outcome => closeRequest(request, outcome)} onConflict={sync.refresh}
    onWorking={working => trackSend(request.key, working)}
    automatic={request.automatic}
    reviewSource={request.source.type === 'review-thread' ? { review: request.source.review, thread: request.source.thread } : undefined} />
  const draftTarget = openThread ?? (threadTarget?.keepDraft ? threadTarget.selection : undefined)
  const commentDraft = board && postKey && (drafts.get(postKey) ?? newRequestDraft(
    openThread ? [openThread.id] : threadTarget!.selection, threadTarget?.region, sync.readDraft(draftTarget)))
  const canvasComposer = board && canComment && postKey && commentDraft && (openThread?.messages?.length ?? 0) < 256 &&
    <AgentRequest key={postKey} board={board} session={session} author={name}
    post={{ reply: !!openThread, onPost: post, onEdit: (text, attempt) => sync.editDraft(draftTarget, text, attempt),
      point: threadTarget && threadTarget.selection.length < 2 ? { x: threadTarget.x, y: threadTarget.y } : undefined }}
    publicContext={!!threadTarget && !threadTarget.anchor && (threadTarget.selection.length > 1 || !!threadTarget.region)}
    draft={commentDraft} update={draft => updateRequest(postKey, typeof draft === 'function'
      ? draft(requestDrafts.current.get(postKey) ?? commentDraft) : draft)}
    objects={byId} previews={artifactStatuses} pending={sync.pending || !!gestures.objectDraft.length} people={collaborators}
    onClose={closeThread} onConflict={sync.refresh}
    onSent={(outcome, thread) => {
      const submitted = requestDrafts.current.get(postKey)
      updateRequest(postKey)
      if (submitted?.attempt) sync.clearSubmitted(draftTarget, submitted.attempt.attempt)
      sync.refresh()
      if (activePost.current !== postKey) return
      if (thread) {
        if (threadTarget) tour.note()
        setThreadTarget(undefined)
        setThreadId(thread)
        setOpenReview(undefined)
      } else if (outcome === 'expired') setThreadTarget(undefined)
      setAgentStatus({ status: outcome })
    }}
    onWorking={(working, attempt) => {
      trackSend(postKey, working)
      if (working || !attempt || openThread) return
      const saved = requestDrafts.current.get(postKey)
      if (saved?.feedback?.kind === 'retry' && activePost.current !== postKey) {
        sync.checkPin(attempt)
        sync.refresh()
      } else sync.finishPin(attempt, !saved)
    }} />
  async function finishDeletion(resource: DeleteResource) {
    if (resource.kind === 'canvas' && resource.id === id) {
      // The navigation path may contain an ancestor another participant deleted.
      for (let index = visit.parents.length - 1; index >= 0; index--) {
        const parent = visit.parents[index]!
        const path = '/boards/' + encodeURIComponent(parent.id)
        const response = await fetch('/api' + path, { cache: 'no-store', signal: AbortSignal.timeout(3000) }).catch(() => undefined)
        if (response?.ok) {
          const next = { id: parent.id, visitId: requestId(), user: visit.user, parents: visit.parents.slice(0, index), view: parent.view }
          history.replaceState({ canvas: next }, '', path)
          navigate(next)
          return
        }
      }
      location.replace('/')
      return
    }
    setDeleting(undefined)
    sync.refresh()
    reviewReads.revalidate()
  }
  const area = threadTarget?.region
  const areaMark = area && screenPoint(area, view)

  if (!capture && !board && sync.access && renderAccess) return renderAccess(id, async () => sync.refresh())

  return <div className="canvas-app" inert={opening} data-focus={focused || undefined} data-capture={capture || undefined} data-zen={zen || undefined}>
    {deleting && <DeleteResourceDialog resource={deleting} session={session} onSessionEnded={onSessionEnded}
      onCancel={() => setDeleting(undefined)} onDeleted={() => finishDeletion(deleting)} />}
    {!capture && <header className="canvas-header">
      {shared ? <img src={theme === 'dark' ? darkSymbol : lightSymbol} alt="Scena" width={26} height={22} /> :
        <a href="/" className="canvas-home" aria-label="Scena catalog">
          <img src={theme === 'dark' ? darkSymbol : lightSymbol} alt="" width={26} height={22} />
        </a>}
      <CanvasPath parents={visit.parents} title={board?.title || 'Canvas'} open={navigation.open} />
      {board && !canEdit && <span className="canvas-role">{board.role === 'commenter' ? 'Can comment' : 'View only'}</span>}
      <Participants people={collaborators} width={size.w} follow={follow} toggle={id => follow === id ? interruptFollow() : setFollow(id)} />
      <div className="canvas-header-actions">
        {spotlightPresenter?.presentation && <button className={buttonClass + ' canvas-primary'} type="button"
          aria-label={'Join live presentation from ' + personName(spotlightPresenter)}
          title={'Join live presentation from ' + personName(spotlightPresenter)} onClick={() => {
            setFollowPresenter(spotlightPresenter.session)
            setFramePresentation(true)
            setPresentation(spotlightPresenter.presentation!.frame)
            gestures.reset()
          }}><Play /><span>Join live</span></button>}
        <div ref={setActionSlot} className="contents" />
        {(!!artifacts.length || source.some(object => object.kind === 'frame' && !object.slide_template)) && <button ref={presentButton} type="button" className={buttonClass + ' canvas-primary'} data-ui
          aria-label="Present" title="Present" onClick={startPresentation}><Play aria-hidden="true" /><span>Present</span></button>}
        {focused && <button ref={exitFocusButton} type="button" className={buttonClass} data-ui
          aria-label="Exit focus" title="Exit focus (Esc)" onClick={exitFocus}><Minimize2 aria-hidden="true" /></button>}
        {!focused && !compactHeader && <ThemeMenu />}
        {canComment && !focused && !smallHeader && <button type="button" title="Comment area" aria-label="Comment area" className={buttonClass + ' canvas-comment-area'}
          aria-expanded={!!(areaPicker || area)} onClick={event => controls.run('commentArea', event.currentTarget)}><MessageSquarePlus /></button>}
        {!shared && !focused && !compactHeader && board && (!session || board.manage_access) && (!local || !!resourceHeaders('canvas', id).Authorization) && <ResourceMenu
          resource={{ kind: 'canvas', id, title: board.title }} onDelete={setDeleting} label="Canvas options">{!viewOnly && <PublishedSlidesAccess board={board} session={session} />}</ResourceMenu>}
        {!focused && compactHeader && <Menu.Root>
          <Menu.Trigger data-tour="options" ref={optionsButton} className={buttonClass + ' grid place-items-center'} aria-label="Canvas options" title="Canvas options">
            <Ellipsis aria-hidden="true" />
          </Menu.Trigger>
          <Menu.Portal><Menu.Positioner data-ui side="bottom" align="end" sideOffset={4} className="z-20">
            <Menu.Popup className={menuPopup}>
              {canComment && smallHeader && <Menu.Item className={menuItem + ' gap-2'} onClick={() => controls.run('commentArea', optionsButton.current ?? undefined)}><MessageSquarePlus size={16} />Comment area</Menu.Item>}
              <ThemeOptions />
              {board && !viewOnly && <PublishedSlidesAccess board={board} session={session} />}
              {!shared && board && (!session || board.manage_access) && (!local || !!resourceHeaders('canvas', id).Authorization) && <DeleteResourceItem kind="canvas" onClick={() => setDeleting({ kind: 'canvas', id, title: board.title })} />}
            </Menu.Popup>
          </Menu.Positioner></Menu.Portal>
        </Menu.Root>}
        {board?.manage_access && session && <CanvasAccess board={id} title={board.title} session={session} onSessionEnded={onSessionEnded ?? (() => {})} onAccessChanged={() => { sync.refresh(); reviewReads.revalidate() }} />}
        {!focused && !shared && <button type="button"
          className={buttonClass + ' canvas-primary review-button-primary'} disabled={!controls.enabled('artifact')} aria-label="Add artifact" title="Add artifact"
          aria-expanded={picker} onClick={event => controls.run('artifact', event.currentTarget)}><Plus /><span>Artifact</span></button>}

      </div>
    </header>}

    <main ref={stage} className="canvas-stage" data-tool={space ? 'hand' : activeTool} data-preview={!!openPreview || undefined} data-dragging={gestures.dragging || undefined}
      {...images.drop} onDragOver={event => { if ((event.dataTransfer.types.includes(transfer.libraryDrag) || event.dataTransfer.types.includes(toolDrag))) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' } else images.drop.onDragOver(event) }} onDrop={event => { const rect = stage.current?.getBoundingClientRect(); const pos = worldPoint({ x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) }, view); const dropped = event.dataTransfer.getData(toolDrag); if (canEdit && draggableTool(dropped)) { event.preventDefault(); if (dropped === 'text' || dropped === 'note') addText(dropped, { x: pos.x - 98, y: pos.y - 50 }); else { const item: CanvasObject = { id: requestId(), kind: dropped, x: pos.x - 80, y: pos.y - 50, w: 160, h: 100, ...(dropped === 'frame' ? { text: 'Frame' } : creationStyles[dropped]) }; sync.update([placeInFrame(item, sourceMap)]); setSelection([item.id]) } } else if (!transfer.dropLibrary(event, pos)) images.drop.onDrop(event) }} style={style} aria-label="Canvas workspace" tabIndex={capture ? -1 : 0}
      onPointerDown={capture ? undefined : event => {
        if (event.target instanceof Element && !event.target.closest('[data-ui]')) {
          // Focus from a click should not draw the keyboard focus ring around the board.
          if (stage.current) stage.current.dataset.pointerFocus = ''
          stage.current?.focus({ preventScroll: true })
        }
        if (event.button === 2) rightPress.current = { start: { x: event.clientX, y: event.clientY }, moved: false,
          object: event.target instanceof Element ? event.target.closest<HTMLElement>('[data-object]')?.dataset.object : undefined }
        if (editing && (activeTool === 'text' || activeTool === 'note') && !(event.target instanceof Element && event.target.closest('[data-ui]'))) return
        if (activeTool === 'laser' && !space && event.button === 0) { laser.point(event, view); return }
        gestures.start(event)
      }}
      onDoubleClick={capture || activeTool !== 'laser' ? undefined : event => {
        const target = event.target instanceof Element && event.target.closest<HTMLElement>('[data-kind="artifact"],[data-kind="canvas"],[data-kind="embed"]')
        const object = target && sourceMap.get(target.dataset.object ?? '')
        if (object) activateObject(object)
      }}
      onContextMenu={capture || focused ? undefined : event => {
        if (!(event.target instanceof Element) || event.target.closest('[data-ui], input, textarea, [contenteditable]')) return
        event.preventDefault()
        if (event.button !== 2) openContext({ x: event.clientX, y: event.clientY }, selected[0])
      }}
      onPointerMove={capture ? undefined : event => {
        const right = rightPress.current
        if (right) right.moved ||= Math.hypot(event.clientX - right.start.x, event.clientY - right.start.y) > 3
        if (activeTool === 'laser' && !space && !(event.buttons & 6)) laser.point(event, view)
        else gestures.move(event)
      }}
      onPointerUp={capture ? undefined : event => {
        gestures.finish(event)
        const right = rightPress.current
        rightPress.current = undefined
        if (event.button === 2 && right && !right.moved) openContext({ x: event.clientX, y: event.clientY }, right.object)
      }}
      onPointerCancel={event => { rightPress.current = undefined; gestures.cancel(event) }} onPointerLeave={() => setCursor()} onLostPointerCapture={gestures.cancel}
      onBlur={event => { if (event.target === event.currentTarget) delete event.currentTarget.dataset.pointerFocus }}>
      <LayerProvider value={layers}><div className="canvas-world" data-layered={!!layers || undefined} data-subpixel={view.zoom < .001 || undefined} style={{ transform: `scale(${view.zoom}) translate(${-view.x}px, ${-view.y}px)` }}>
        {displayed.filter(object => object.kind === 'frame').map(object =>
          <FrameCard scale={frameScale(object)} key={object.id} object={object} canEdit={canEdit}
            selected={selected.includes(object.id)} editing={editing?.id === object.id}
            onEdit={editObject} onCancel={editing?.id === object.id ? () => setEditing(undefined) : undefined}
            onSave={editing?.id === object.id ? text => saveText(object, text) : undefined} />)}
        {gestures.markDraft?.kind === 'frame' && <FrameCard scale={view.zoom} draft object={gestures.markDraft} />}
        {visibleCanvases.map(object => <CanvasCard key={object.id + object.board} object={object} bounds={worldBounds(object, byId)}
          clipPath={clipFor(object)} scale={view.zoom} selected={selected.includes(object.id) || gestures.connectFrom === object.id}
          canEdit={canEdit} placeholder={capture || shared} onDelete={!capture && !shared && (!local || object.board && resourceHeaders('canvas', object.board).Authorization) ? setDeleting : undefined} onOpen={() => activateObject(object)} />)}
        {!clean && displayed.filter(object => String(object.kind) === 'embed').map(object => <WebEmbed key={object.id}
          object={object} bounds={worldBounds(object, byId)} scale={view.zoom} clipPath={clipFor(object)} canEdit={canEdit}
          selected={selected.includes(object.id)} interactive={!capture && activeEmbed === object.id} onActivate={() => { interruptFollow(); setActiveEmbed(object.id); setTool('select') }} />)}
        {visibleImages.map(object => <ImageCard scale={view.zoom} capture={capture} clipPath={clipFor(object)} key={object.id + object.image} object={object} board={id}
          saved={sync.savedImages.has(object.image ?? '')} bounds={worldBounds(object, byId)} selected={selected.includes(object.id)}
          onPhase={ready => onPhase(object.id, { phase: ready ? 'ready' : 'unavailable' })} />)}
        {!clean && <MarkLayer scale={view.zoom < .01 ? view.zoom : undefined} objects={displayed} byId={byId} moving={overrides} draft={gestures.markDraft && applyCreationStyle(gestures.markDraft)} staleRevision={staleRevision} />}
        {!clean && displayed.filter(object => shapeLabel(object) && (object.text || editing?.id === object.id) && (view.zoom >= .01 || editing?.id === object.id)).map(object => <ShapeLabel key={object.id} object={object}
          bounds={labelBounds(object, byId)} clipPath={frameClipPath(labelBounds(object, byId), frameFor(object), object)} editing={canEdit && editing?.id === object.id} caret={editing?.caret}
          onCancel={() => setEditing(undefined)} onSave={text => saveText(object, text)}
          onHeight={content => fitText(object, content)} movable={canEdit && selected.length === 1 && selected.includes(object.id) && line(object) && !object.locked} />)}
        {artifactLayouts.map(({ object, bounds, clipped, frame }) => <ArtifactCard clipped={clipped}
          frame={frame} neighbors={artifactSurfaces} actionSlot={actionSlot}
          key={object.id + (object.review ?? '')} object={object}
          bounds={bounds} viewport={captureBounds} reads={reviewReads} focusMode={!!focused}
          capture={capture} viewOnly={viewOnly} boardId={id} boardRole={board?.role}
          session={session} onDelete={!capture && !shared && (!local || object.review && resourceHeaders('artifact', object.review).Authorization) ? setDeleting : undefined} scale={focused && openPreview === object.id ? 1 : view.zoom}
          reviewPanel={{
            onTourPost: tour.posted, onWrite: navigation.trackWrite,
            onTourInspect: tour.phase === 'active' && object.id === openPreview ? tour.setInspecting : undefined,
            open: openReview?.artifact === object.id && !picker,
            request: openReview?.artifact === object.id ? openReview.request : undefined,
            overlay: reviewOverlay, inbox: threads,
            onOpen: () => {
              setThreads(false)
              setPicker(false)
              closeThread()
              setOpenReview(current => current?.artifact === object.id ? current : { artifact: object.id })
            },
            onClose: () => {
              setOpenReview(current => current?.artifact === object.id ? undefined : current)
              setRequest(current => current?.source.type === 'review-thread' && current.source.artifact === object.id ? undefined : current)
            },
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
          onSendReview={canComment && localAuthor ? (threadId, opener, automatic) => {
            if (object.review) startRequest({ type: 'review-thread', thread: threadId, artifact: object.id, review: object.review },
              [object.id], opener, automatic)
          } : undefined}
          agentRequest={request?.source.type === 'review-thread' && request.source.artifact === object.id && requestEditor ?
            { thread: request.source.thread, editor: requestEditor } : undefined}
          reviewRequestStatus={board && object.review ? thread =>
            <ThreadRequestStatus board={board.id} receipts={receiptsForThread(agentReceipts.receipts, { review: object.review!, thread })} /> : undefined}
          onComment={canComment ? () => inspectComment(object.id) : undefined}
          selected={selected.includes(object.id) || gestures.connectFrom === object.id} active={openPreview === object.id}
          showTinyActions={selected.length === 1 && selected[0] === object.id}
          onFocus={restoreFocus => {
            focusOpener.current = restoreFocus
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
          {canEdit && selected.includes(object.id) && !object.locked && openPreview !== object.id && <ResizeHandle cornerOnly />}
        </ArtifactCard>)}
        {displayed.filter(object => (object.kind === 'note' || object.kind === 'text') &&
          (view.zoom >= .01 || Math.max(object.w, object.h) * view.zoom >= 1.5)).map(object => {
          const bounds = worldBounds(object, byId)
          const chosen = selected.includes(object.id) || gestures.connectFrom === object.id
          const editor = canEdit && editing?.id === object.id ? {
            caret: editing.caret, onCancel: () => setEditing(undefined), onSave: (text: string) => saveText(object, text),
            onHeight: (content: number) => fitText(object, content),
          } : undefined
          return <TextCard key={object.id} object={object} x={bounds.x} y={bounds.y} clipPath={frameClipPath(bounds, frameFor(object), object)}
            scale={chosen || editor ? view.zoom : undefined} selected={chosen} editor={editor} staleRevision={staleRevision(object)} canEdit={canEdit} />
        })}
        {!clean && threadObjects.map((object, index) => <ThreadPin scale={view.zoom} key={object.id} object={object}
          bounds={worldBounds(object, byId)} number={index + 1} selected={threadId === object.id} movable={canMovePin}
          onOpen={() => showThread(object)} />)}
        {!capture && <SelectionMarks scale={view.zoom} selected={gestures.connectFrom ? [...new Set([...selected, gestures.connectFrom])] : selected}
          collaborators={collaborators} objects={byId} canResize={canEdit} viewport={largeBoard ? frameViewport : undefined} />}
        {!capture && gestures.bindHints.map(id => {
          const object = byId.get(id)
          const b = object && clippedBounds(object, byId)
          return b && <div key={id} className="canvas-bind-hint" data-kind={object.kind}
            style={{ ...zoomStyle(view.zoom), left: b.x - 4, top: b.y - 4, width: b.w + 8, height: b.h + 8 }} />
        })}
        {!capture && <DockGuides guides={gestures.dockLines} zoom={view.zoom} />}
        {!capture && canEdit && !space && activeTool === 'select' && selected.length === 1 && (() => {
          const object = byId.get(selected[0]!)
          if (!object || object.locked || !line(object)) return null
          const points = lineVertices(object, worldBounds(object, byId), byId)
          const middle = (a: Point, b: Point) => bendMiddle(a, b, lineBend(object))
          const vertices = points.flatMap((point, index) => {
            const endpoint = object.closed ? undefined : index === 0 ? 'start' : index === points.length - 1 ? 'end' : undefined
            const previous = points[index - 1] ?? (object.closed ? points.at(-1) : undefined)
            return [
              ...(previous && points.length < 2048 && object.style?.route !== 'elbow' ? [<span key={`mid-${index}`} className="canvas-endpoint" data-midpoint
                data-vertex={index} data-object={object.id} title={canBend(object) ? 'Drag to bend · Alt-drag to insert a vertex' : 'Insert vertex'} style={{ ...zoomStyle(view.zoom),
                  left: middle(previous, point).x, top: middle(previous, point).y }} aria-hidden="true" />] : []),
              <span key={index} className="canvas-endpoint" data-endpoint={endpoint} data-vertex={endpoint ? undefined : index}
                data-object={object.id} data-selected-vertex={gestures.vertexSelection?.id === object.id && gestures.vertexSelection.indices.includes(index) || undefined}
                title={endpoint ? 'Drag endpoint · Double-click to toggle arrowhead' : 'Drag vertex · Shift-click to select · Alt-click to remove'}
                data-bound={(endpoint === 'start' && object.from || endpoint === 'end' && object.to) ? '' : undefined}
                style={{ ...zoomStyle(view.zoom), left: point.x, top: point.y }} aria-hidden="true" />,
            ]
          })
          const segments = elbowSegments(object, worldBounds(object, byId), byId)
          return [...vertices, ...segments.flatMap((segment, index) => {
            const { a, b } = segment
            if (segment.stub || Math.hypot(a.x - b.x, a.y - b.y) * view.zoom < 18) return []
            const vertical = Math.abs(a.x - b.x) < 1e-7
            return [<span key={`elbow-${index}`} className="canvas-endpoint canvas-elbow-handle"
              data-object={object.id} data-elbow-segment={index} data-axis={vertical ? 'x' : 'y'}
              data-fixed={segment.fixed || undefined} title="Drag segment"
              style={{ ...zoomStyle(view.zoom), left: (a.x + b.x) / 2, top: (a.y + b.y) / 2 }} aria-hidden="true" />]
          })]
        })()}
        {!capture && canEdit && !space && activeTool === 'select' && selected.length === 1 && (() => {
          const object = byId.get(selected[0]!)
          if (!object || object.kind !== 'ellipse' || !object.pie || object.locked) return
          const bounds = worldBounds(object, byId)
          return (['start', 'end'] as const).map(end => {
            const angle = object.pie![end]
            const position = transformedPoint({ x: bounds.x + bounds.w / 2 + Math.cos(angle) * bounds.w / 2,
              y: bounds.y + bounds.h / 2 + Math.sin(angle) * bounds.h / 2 }, bounds, object)
            return <span key={end} className="canvas-endpoint canvas-pie-angle" data-pie-angle={end} data-object={object.id}
              style={{ ...zoomStyle(view.zoom), left: position.x, top: position.y }} aria-hidden="true" />
          })
        })()}
        {gestures.eraseDraft.map(id => {
          const object = byId.get(id)
          if (!object) return null
          const b = visibleBounds(object, byId)
          return <div key={id} className="canvas-marquee" style={{ ...zoomStyle(view.zoom), left: b.x, top: b.y, width: b.w, height: b.h }} />
        })}
        {gestures.marquee && <div className="canvas-marquee" style={{ ...zoomStyle(view.zoom), left: gestures.marquee.x, top: gestures.marquee.y,
          width: gestures.marquee.w, height: gestures.marquee.h }} />}
        {!!gestures.lasso.length && <svg className="canvas-lasso" aria-hidden="true">
          <polygon points={gestures.lasso.map(point => `${point.x},${point.y}`).join(' ')} vectorEffect="non-scaling-stroke" />
        </svg>}
      </div></LayerProvider>
      {!capture && (['x', 'y'] as const).map(axis => {
        const guide = gestures.snapGuides[axis]
        if (guide === undefined) return null
        const position = screenPoint({ x: guide, y: guide }, view)[axis]
        return <div key={axis} className="canvas-snap-guide" data-axis={axis} aria-hidden="true"
          style={axis === 'x' ? { left: position } : { top: position }} />
      })}
      {!capture && <LaserLayer local={laser.laser} collaborators={collaborators} camera={view} />}
      {!capture && collaborators.map(person => {
        if (person.x === undefined || person.y === undefined) return null
        return <RemoteCursor key={person.session} person={person} x={person.x} y={person.y} view={view} size={size} />
      })}
    </main>
    <div ref={setReviewOverlay} className="canvas-review-overlay" />

    {!capture && <>
      {images.feedback}
      {transfer.panel}
      {cropEditor && canEdit && <ImageCropEditor board={id} object={cropEditor} close={() => setCropEditor(undefined)} save={object => { if (sameObject(sourceMap.get(object.id), cropEditor)) sync.update([object]); else sync.setNotice('The image changed. Open crop again.') }} />}
      {transfer.notice && <div className="canvas-status" role="status">{transfer.notice}<button className={buttonClass} type="button" onClick={transfer.clearNotice} aria-label="Dismiss import result">×</button></div>}
      <div className="sr-only" aria-live="polite">{selected.length ? `${selected.length} selected` : 'No selection'}</div>
      {areaPicker && <RegionPicker view={view} cancel={() => {
        setAreaPicker(undefined)
        restoreRequestFocus(areaPicker)
      }} choose={region => openComment({
        key: requestId(), x: region.x + region.w / 2, y: region.y + region.h / 2,
        selection: [], region, label: 'Selected area', opener: areaPicker,
      })} />}
      {area && areaMark && <div className="agent-area-mark agent-area-confirmed" aria-hidden="true"
        style={{ left: areaMark.x, top: `calc(var(--canvas-bar-height) + ${areaMark.y}px)`,
          width: area.w * view.zoom, height: area.h * view.zoom }} />}
      {agentStatus?.modal ? createPortal(<div className="agent-thread-notice" role="status">{receipt}</div>, agentStatus.modal)
        : <div className="agent-notice" role="status">{receipt && <span>{receipt}</span>}</div>}
      {!board && !opening && <div className="canvas-empty" role={sync.access ? 'alert' : 'status'}>
        <h2>{sync.access || 'Reconnecting…'}</h2>
        {sync.access && !shared && <a href="/">Back to catalog</a>}
      </div>}
      {board && !source.length && <div className="canvas-empty">
        <h2>Empty canvas</h2>
        <p>{canEdit ? shared ? 'Choose a canvas tool to get started.' : 'Add an HTML artifact or choose a canvas tool.' : 'The board has no objects yet.'}</p>
      </div>}
      {(canComment && !!sync.drafts.length || canEdit && !!sync.drawingRecovery) && <section className="canvas-panel canvas-recovery" aria-label="Unsaved draft">
        {canComment && !!sync.drafts.length && <>
          <h2>Unsaved draft</h2>
          <p role="alert">Copy your text before trying again.</p>
          <textarea readOnly aria-label="Unsaved text" value={sync.drafts[0]} onFocus={event => event.target.select()} />
          <button className={buttonClass} type="button" onClick={sync.dismissDraft}>Discard draft</button>
        </>}
        {canEdit && !!sync.drawingRecovery && <>
          <h2>Unsaved drawing edits</h2>
          <p role="alert">{sync.drawingRecovery} {sync.drawingRecovery === 1 ? 'edit could' : 'edits could'} not be saved. Download the changes for recovery.</p>
          <button className={buttonClass} type="button" onClick={sync.downloadDrawingRecovery}>Download drawing edits</button>
          <button className={buttonClass} type="button" onClick={sync.discardDrawingRecovery}>Discard drawing recovery</button>
        </>}
      </section>}
      {board && status && <div className="canvas-status" role="status">{status}</div>}
      {followed && <button type="button" className={buttonClass + ' canvas-follow'} onClick={interruptFollow}>
        <Focus />Following {personName(followed)}{!followingView && " · Waiting for a selection"} <X />
      </button>}
      {gestures.linePending && <div className="canvas-path-actions canvas-panel" data-ui role="group" aria-label="Path creation"><button type="button" className={buttonClass} onClick={() => gestures.finalizeLine()}>Finish path</button><button type="button" className={buttonClass} onClick={gestures.reset}>Cancel path</button></div>}
      {gestures.connectFrom && <p className="canvas-connect-hint" role="status">Choose an object to connect</p>}
      {(canComment || !!selectedLabels.length || selected.some(id => !!byId.get(id)?.link)) && !focused && !openPreview && (activeTool === 'select' || activeTool === 'hand' || activeTool === 'lasso' || activeTool === 'draw' && !panWithFinger) && !!selected.length && <SelectionToolbar stage={stage} view={view}
        selection={selected.map(id => {
          const object = byId.get(id)!
          return clippedBounds(object, byId) ?? visibleBounds(object, byId)
        })}>
        {canEdit && nonThreadSelection && <>
          <CommandButton id="style" controls={controls} />
          <CommandButton id="arrange" controls={controls} />
        </>}
        {canComment && <CommandButton id="commentSelection" controls={controls} />}
        {!!selectedLabels.length && <ShapeLabelReader key={JSON.stringify(selectedLabels.map(label => label.id))} labels={selectedLabels} />}
        {nonThreadSelection && (canEdit || selected.some(id => !!byId.get(id)?.link)) && <CommandChooser label="More selection actions"
          ids={['duplicate', 'delete', 'group', 'ungroup', 'wrap', 'rename', 'cropImage', 'closePath', 'openPath', 'bindText', 'unbindText', 'wrapText', 'toggleLock', 'copyHtml', 'copyStyle', 'pasteStyle', 'selectFrameContents', 'releaseFrameContents', 'wireframeToCode', 'objectLink', 'copyObjectLink', 'followLink', 'zoomSelection'].filter(id => controls.enabled(id as Command)) as Command[]}
          controls={controls}><Ellipsis aria-hidden="true" /></CommandChooser>}
      </SelectionToolbar>}
      {inspector && canEdit && (!!selected.length || !!creationObject) && !focused && <SelectionInspector section={inspector} close={closeInspector} controls={controls} creation={creationInspector}>
        {selected.length && !creationInspector ? <SelectionTools coverLocked={board?.cover_locked} ids={selected} objects={byId} update={sync.update} section={inspector} /> : creationObject && <SelectionTools ids={[creationObject.id]} objects={new Map([[creationObject.id, creationObject]])} update={items => { const item = items[0]; if (item) setCreationStyles(current => ({ ...current, [activeTool]: { style: item.style, color: item.color, stroke: item.stroke, filled: item.filled, dashed: item.dashed, font_size: item.font_size } })) }} section="style"/>}
      </SelectionInspector>}
      {board && !capture && !opening && !focused && !zen && !presentation && !picker && !deleting &&
        tour.phase !== 'off' && (tour.phase === 'active' || !threads && !threadTarget && !openThread && !openReview) &&
        <CanvasTour key={openReview?.artifact} tour={tour} canComment={canComment} canSend={localAuthor}
          hasArtifact={artifacts.some(item => {
            const snapshot = reviewSnapshots[item.id]
            return snapshot && !snapshot.transfer_read_only && (!session || snapshot.capabilities?.comment) && (!local || (snapshot.local_write ?? localAuthor))
          })}
          picking={!!areaPicker} composing={!!threadTarget} thread={!!openThread} review={!!openReview} small={smallHeader} />}
      {board && !capture && <CanvasDock dock={dock} tool={activeTool} controls={controls} remembered={remembered} zoom={view.zoom} inboxButton={inboxButton} onReady={onDockReady} />}
      {images.input}
      {viewPanel && !focused && !zen && <ViewPanel label={viewPanel === 'preferences' ? 'Canvas preferences' : viewPanel === 'objects' ? 'Canvas objects' : 'Search canvas'} close={closeViewPanel}>
        {viewPanel === 'preferences' ? <>
          <button type="button" className={buttonClass} onClick={() => { closeViewPanel(); tour.start() }}>Replay canvas tour</button>
          <ViewSettings settings={viewSettings} update={updateViewSettings} count={source.length}
          background={board?.background ?? ''} setBackground={canEdit ? sync.updateBackground : undefined}
          dimensions={sceneBounds(source.map(object => visibleBounds(object, sourceMap)))} /></>
          : <ObjectSearch key={viewPanel} objects={source} selection={selected} reveal={revealObject} initialSearch={viewPanel === 'search'} />}
      </ViewPanel>}
      {minimap && !focused && !zen && <Minimap objects={byId} camera={view} size={size}
        onCamera={next => { interruptFollow(); setCamera(next) }} fit={fit} close={() => setMinimap(false)} />}
      {viewOnly && !zen && <button type="button" className={buttonClass + ' canvas-view-exit'} onClick={toggleViewMode} aria-label="Exit view mode"><Eye />Exit view mode</button>}
      {zen && <button type="button" className={buttonClass + ' canvas-zen-exit'} onClick={toggleZen} aria-label="Exit zen mode"><EyeOff />Exit zen mode</button>}
      {contextMenu && <div className="canvas-command-popup canvas-context-menu" role="dialog" aria-label="Canvas actions" onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); setContextMenu(undefined); stage.current?.focus() }
        }}
        style={{ left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 248)), top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 320)) }}>
        <CommandList ids={(selected.length ? ['style', 'arrange', 'commentSelection', 'duplicate', 'delete', 'group', 'ungroup', 'wrap', 'rename', 'cropImage', 'toggleLock', 'wrapText', 'closePath', 'openPath', 'bindText', 'unbindText', 'copyHtml', 'copyStyle', 'pasteStyle', 'selectFrameContents', 'releaseFrameContents', 'wireframeToCode', 'objectLink', 'copyObjectLink', 'followLink', 'zoomSelection']
          : ['artifact', 'image', 'selectAll', 'lockAll', 'unlockAll', 'clearDrawing', 'fit', 'palette']).filter(id => controls.enabled(id as Command)) as Command[]}
          controls={controls} choose={(id, opener) => controls.run(id, opener)} />
      </div>}
      {clearDrawing && <Dialog.Root open onOpenChange={open => { if (!open) setClearDrawing(false) }}>
        <Dialog.Portal>
          <Dialog.Backdrop data-ui className="identity-backdrop fixed inset-0 z-40" />
          <Dialog.Viewport data-ui className="fixed inset-0 z-40 grid place-items-center overflow-auto p-4">
            <Dialog.Popup className="identity-popup w-full max-w-[420px] rounded-surface border border-solid border-border bg-panel outline-none">
              <Dialog.Title className="review-heading m-0">Clear drawing?</Dialog.Title>
              <Dialog.Description className="my-3 text-sm leading-relaxed text-muted">Remove unlocked drawing elements. Keep previews, canvas links, locked elements and conversations. You can undo this edit.</Dialog.Description>
              <div className="mt-4 flex justify-end gap-2">
                <ReviewButton autoFocus onClick={() => setClearDrawing(false)}>Cancel</ReviewButton>
                <ReviewButton primary onClick={() => {
                  const protectedIds = new Set<string>()
                  for (const item of source) {
                    if (!item.locked && !['artifact', 'canvas', 'thread', 'connection'].includes(item.kind)) continue
                    protectedIds.add(item.id)
                    let parent = item.kind === 'thread' ? undefined : item.anchor ?? item.frame
                    while (parent && !protectedIds.has(parent)) { protectedIds.add(parent); const object = sourceMap.get(parent); parent = object?.anchor ?? object?.frame }
                  }
                  remove(source.filter(item => !protectedIds.has(item.id)).map(item => item.id))
                  setClearDrawing(false)
                }}>Clear drawing</ReviewButton>
              </div>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>}
      {linkEditor && <dialog open className="canvas-transfer canvas-link-dialog" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); setLinkEditor(undefined) } }} aria-label="Edit object link" data-ui>
        <header><h2 className="review-heading m-0">Edit object link</h2><IconButton icon="close" label="Close" onClick={() => setLinkEditor(undefined)} /></header>
        <form className="canvas-transfer-body" onSubmit={event => {
          event.preventDefault(); const object = byId.get(linkEditor.id); if (!object || !canEdit) return
          const value = linkEditor.value.trim(); const link = value.startsWith('#') && byId.has(value.slice(1)) ? value : portableLink(safeWebAddress(value))
          if (value && !link) { const field = event.currentTarget.querySelector('input'); field?.setCustomValidity('Enter a valid web address or #object-id.'); field?.reportValidity(); return }
          if (object.kind === 'embed' && !link) return; sync.update([{ ...object, link }]); setLinkEditor(undefined)
        }}>
          <label>Web address or object ID<input className={fieldClass} autoFocus value={linkEditor.value} placeholder="https://… or #object-id" onChange={event => { event.target.setCustomValidity(''); setLinkEditor({ ...linkEditor, value: event.target.value }) }}/></label>
          <div className="canvas-transfer-row"><button type="submit" className="review-button review-button-primary canvas-transfer-action">Save link</button><button type="button" className="review-button review-button-surface canvas-transfer-action" onClick={() => { const object = byId.get(linkEditor.id); if (object && canEdit && object.kind !== 'embed') sync.update([{ ...object, link: undefined }]); setLinkEditor(undefined) }}>Remove link</button></div>
        </form>
      </dialog>}
      {palette && <CommandPalette controls={controls} close={() => setPalette(undefined)} opener={palette.opener} help={palette.help} />}
      {picker && canEdit && <ArtifactPicker board={id} authenticated={!!session} contained={new Set(source.flatMap(object => object.review ? [object.review] : []))} onAttach={attach} onClose={() => setPicker(false)} />}
      {board && threads && !openThread && !threadTarget && <CanvasInbox filters={inboxFilters} board={board} threads={threadObjects} reviewThreads={reviewThreads} agentReceipts={agentReceipts}
        onOpen={thread => showThread(thread, true)} onOpenReview={(artifact, thread) => openReviewThread(artifact, thread, true)}
        onClose={() => { setThreads(false); restoreRequestFocus(inboxButton.current ?? undefined) }} />}
      {(openThread || canComment && threadTarget) && <ThreadPanel key={postKey} thread={openThread}
        onSend={canComment && localAuthor ? (thread, opener) => {
          if (requestEditor && request?.source.type === 'canvas-thread') closeRequest(request)
          else startRequest({ type: 'canvas-thread' }, [thread.id], opener)
        } : undefined}
        agentRequest={request?.source.type === 'canvas-thread' && forwardDraft?.context.selection[0] === openThread?.id ? requestEditor : undefined}
        requestStatus={board && openThread && <ThreadRequestStatus board={board.id}
          receipts={receiptsForThread(agentReceipts.receipts, { canvasThread: openThread.id })} />}
        composer={canvasComposer}
        aboveSpace={areaMark && areaMark.y >= size.h / 2 ? areaMark.y - 24 : undefined}
        number={threadNumber} onBack={threads ? closeThread : undefined}
        target={threadTarget} canComment={canComment} staleRevision={!!openThread && staleRevision(openThread)}
        onClose={() => {
          closeThread()
          if (threadTarget?.opener) restoreRequestFocus(threadTarget.opener)
        }}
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
    {pairing && board && <PresentationRemote board={board} people={collaborators} pairing={pairing} send={sendRemoteCommand} close={() => setPairing(undefined)} />}
    {presentation && board && (framePresentation
      ? <FramePresentation board={viewOnly ? { ...board, role: 'viewer' } : board} initial={presentation} reads={reviewReads} session={session} saving={sync.pending}
        presenceId={sync.presenceId} participants={collaborators} onUpdate={put => { if (canEdit) sync.update(put) }} initialFollow={followPresenter}
        onJoin={requestJoin} onHand={raiseHand} onLaser={updateLaser} onPlayback={updatePlayback} onReaction={updateReaction}
        onExit={exitPresentation} onSnapshot={onSnapshot} />
      : <Presentation board={board} initial={presentation} reads={reviewReads}
        snapshots={reviewSnapshots} session={session} onExit={exitPresentation} onSnapshot={onSnapshot} />)}
  </div>
}

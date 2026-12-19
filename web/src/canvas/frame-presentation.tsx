import { MAX_BOARD_OBJECTS } from './model'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronUp, ClipboardList, Copy, Eye, EyeOff, Hand, List, Maximize, Minimize, Pause, Play, Plus, RotateCcw, ThumbsUp, X } from 'lucide-react'
import type { Session } from '../access/hosted-api'
import type { BoardReviewSync } from '../review/board-review-sync'
import type { Snapshot } from '../review/use-review'
import { buttonClass } from '../ui/review-controls'
import { requestId } from '../request-id'
import type { Board, CanvasObject, Laser, Point, Presence, SlidePlayback } from './model'
import { FrameSlide } from './frame-slide'
import { orderedSlides, revealSteps, slideContents, slideTitle } from './slide-model'
import { personName } from './marks'
import { publicationRequest, publishedSlidesChanged, usePublishedSlides, type IssuedPublication } from './slide-publication'
import QRCode from 'qrcode'
import { cloneLayout, SlideTemplates } from './slide-templates'
import { LaserLayer, useLaser } from './laser'
import { openSlideCapture, rasterizeSlide, writePdf, writePowerPoint } from './slide-export'
import './presentation.css'
import './frame-presentation.css'

type Props = {
  board: Board
  saving: boolean
  initial: string
  reads: BoardReviewSync<Snapshot>
  session?: Session
  onExit: () => void
  onSnapshot: (id: string, snapshot?: Snapshot) => void
  onUpdate: (objects: CanvasObject[]) => void
  onPlayback: (playback?: SlidePlayback) => void
  onReaction: (reaction: Presence['reaction']) => void
  participants: Presence[]
  presenceId: string
  initialFollow?: string
  onJoin: (target?: string) => void
  onHand: (raised: boolean) => void
  onLaser: (laser?: Laser, point?: Point) => void
}

function privateNotes(board: Board, session?: Session) {
  return 'scena/slide-notes/' + board.id + '/' + (session?.user.id ?? 'local')
}

function useNotes(key: string) {
  const [notes, setNotes] = useState<Record<string, string>>(() => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '{}')
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ?
        Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : {}
    }
    catch { return {} }
  })
  function save(id: string, text: string) {
    const next = { ...notes, [id]: text }
    setNotes(next)
    try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Keep the note in this session. */ }
  }
  return { notes, save }
}

export function FramePresentation(props: Props) {
  const { board, saving, initial, reads, session, onExit, onSnapshot, onUpdate, onPlayback, onReaction, participants, presenceId, initialFollow, onJoin, onHand, onLaser } = props
  const editor = board.role === 'editor'
  const allSlides = orderedSlides(board.objects, true)
  const slides = orderedSlides(board.objects)
  const downloadRestricted = allSlides.some(item => item.slide_no_download)
  const canDownload = editor || !downloadRestricted
  const [current, setCurrent] = useState(initial)
  const [step, setStep] = useState(0)
  const [organizing, setOrganizing] = useState(false)
  const [editReveals, setEditReveals] = useState(false)
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const draggingSlides = useRef<string[]>([])
  const [selectedSlides, setSelectedSlides] = useState<string[]>([])
  const [notesOpen, setNotesOpen] = useState(false)
  const [notesSize, setNotesSize] = useState(16)
  const notes = useNotes(privateNotes(board, session))
  const [hidden, setHidden] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [autoplay, setAutoplay] = useState(false)
  const [interval, setIntervalSeconds] = useState(5)
  const [broadcast, setBroadcast] = useState(false)
  const [admission, setAdmission] = useState(false)
  const [admitted, setAdmitted] = useState<string[]>([])
  const [spotlight, setSpotlight] = useState(false)
  const [handRaised, setHandRaised] = useState(false)
  const [laserActive, setLaserActive] = useState(false)
  const [pair, setPair] = useState<{ key: string, id: string }>()
  const pairKey = pair?.key
  const [pairQr, setPairQr] = useState('')
  const [shareLink, setShareLink] = useState('')
  const published = usePublishedSlides(board, session)
  const [publishing, setPublishing] = useState<Board>()
  const [publicationStep, setPublicationStep] = useState(0)
  const seenCommands = useRef(new Set<string>())
  const pairLink = pair ? location.origin + '/boards/' + board.id + '?remote=' + presenceId + '&pair=' + pair.id + '#' + pair.key : ''
  useEffect(() => {
    if (!pairLink) { setPairQr(''); return }
    let active = true
    void QRCode.toDataURL(pairLink, { margin: 2, width: 240, color: { dark: '#382820', light: '#faf9f6' } }).then(url => {
      if (active) setPairQr(url)
    }).catch(() => {})
    return () => { active = false }
  }, [pairLink])
  const [follow, setFollow] = useState<string | undefined>(initialFollow)
  const [printing, setPrinting] = useState(false)
  const [exporting, setExporting] = useState<string>()
  const [exportError, setExportError] = useState('')
  const exportStage = useRef<HTMLDivElement>(null)
  const exportAbort = useRef<AbortController>(undefined)
  useEffect(() => () => exportAbort.current?.abort(), [])
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [reactionLog, setReactionLog] = useState<{ id: string, name: string, kind: string }[]>([])
  const seenReactions = useRef(new Set<string>())
  const dialog = useRef<HTMLDialogElement>(null)
  const ownsFullscreen = useRef(false)
  const stage = useRef<HTMLDivElement>(null)
  const exit = useRef<HTMLButtonElement>(null)
  const revealControls = useRef<HTMLButtonElement>(null)
  const touch = useRef<{ x: number, y: number }>(undefined)
  const initialFrame = slides.find(frame => frame.id === initial) ?? slides[0]
  const frame = slides.find(frame => frame.id === current) ?? initialFrame
  const index = slides.findIndex(item => item.id === frame?.id)
  const contents = useMemo(() => frame ? slideContents(frame, board.objects) : [], [frame, board.objects])
  const steps = revealSteps(contents)
  const stepIndex = steps.filter(item => item <= step).length
  const finalStep = steps.at(-1) ?? 0
  const person = participants.find(person => person.session === follow && person.presentation)
  const waiting = !!person?.presentation?.admission && !person.presentation.admitted?.includes(presenceId)
  const remote = !!person && !waiting
  const navigationLocked = !!person
  const scale = frame ? Math.min(size.width / frame.w, size.height / frame.h) : 0
  const laserCamera = frame && scale > 0 ? {
    x: frame.x - (size.width - frame.w * scale) / (2 * scale),
    y: frame.y - (size.height - frame.h * scale) / (2 * scale), zoom: scale,
  } : undefined
  const laser = useLaser(laserActive && !printing && !exporting && !waiting && !!laserCamera, onLaser)
  const join = useEffectEvent(onJoin)
  const hand = useEffectEvent(onHand)
  useEffect(() => {
    join(follow)
    return () => join()
  }, [follow])
  useEffect(() => {
    hand(handRaised)
    return () => hand(false)
  }, [handRaised])

  function jump(id: string, step = 0) {
    setCurrent(id)
    setStep(step)
  }
  function next() {
    const nextStep = steps.find(item => item > step)
    if (nextStep !== undefined) setStep(nextStep)
    else if (slides[index + 1]) jump(slides[index + 1]!.id)
    else setAutoplay(false)
  }
  function back() {
    if (stepIndex) setStep(steps[stepIndex - 2] ?? 0)
    else if (slides[index - 1]) {
      const previous = slides[index - 1]!
      jump(previous.id, revealSteps(slideContents(previous, board.objects)).at(-1) ?? 0)
    }
  }
  const playback = useEffectEvent(onPlayback)
  useEffect(() => {
    playback(broadcast && editor && frame ? { frame: frame.id, step, pair_key: pairKey, pair_id: pair?.id, admission: admission || undefined, admitted: admission ? admitted : undefined, spotlight: spotlight || undefined } : undefined)
    return () => playback()
  }, [broadcast, editor, frame?.id, step, pairKey, pair?.id, admission, admitted, spotlight])
  useEffect(() => {
    if (follow && !person) setFollow(undefined)
    if (person?.presentation && !waiting) jump(person.presentation.frame, person.presentation.step)
  }, [follow, person?.presentation?.frame, person?.presentation?.step, waiting])
  const control = useEffectEvent((action: 'next' | 'back' | 'restart') => {
    if (action === 'next') next()
    else if (action === 'back') back()
    else if (initialFrame) jump(initialFrame.id)
  })
  useEffect(() => {
    if (!broadcast || !pairKey || !editor) return
    for (const person of participants) {
      const command = person.controller
      if (command?.target !== presenceId || seenCommands.current.has(command.id)) continue
      seenCommands.current.add(command.id)
      control(command.action)
    }
  }, [participants, broadcast, pairKey, editor, presenceId])
  const advance = useEffectEvent(next)
  useEffect(() => {
    if (!autoplay || remote || waiting) return
    const timeout = window.setTimeout(advance, interval * 1000)
    return () => window.clearTimeout(timeout)
  }, [autoplay, remote, waiting, index, step, interval])
  useEffect(() => {
    const next = participants.flatMap(person => {
      const reaction = person.reaction
      if (!reaction || seenReactions.current.has(reaction.id)) return []
      seenReactions.current.add(reaction.id)
      return [{ id: reaction.id, name: personName(person), kind: reaction.kind }]
    })
    if (next.length) setReactionLog(previous => [...previous, ...next].slice(-5))
  }, [participants])
  useEffect(() => {
    if (!reactionLog.length) return
    const timeout = window.setTimeout(() => setReactionLog(previous => previous.slice(1)), 4000)
    return () => window.clearTimeout(timeout)
  }, [reactionLog])
  useLayoutEffect(() => {
    const element = dialog.current!
    element.showModal()
    exit.current?.focus()
    const target = stage.current!
    const report = () => setSize({ width: target.clientWidth, height: target.clientHeight })
    const resize = new ResizeObserver(report)
    resize.observe(target)
    report()
    const changed = () => {
      const active = !!document.fullscreenElement
      setFullscreen(active)
      if (!active && ownsFullscreen.current) {
        ownsFullscreen.current = false
        setHidden(false)
      }
    }
    document.addEventListener('fullscreenchange', changed)
    return () => {
      resize.disconnect()
      document.removeEventListener('fullscreenchange', changed)
      if (ownsFullscreen.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      element.close()
    }
  }, [])

  function toggleHidden() {
    setHidden(value => !value)
    requestAnimationFrame(() => (hidden ? exit.current : revealControls.current)?.focus())
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else {
        await document.documentElement.requestFullscreen()
        ownsFullscreen.current = true
        setHidden(true)
      }
    } catch { /* Presentation already fills the available viewport. */ }
  }

  function dismiss() {
    if (ownsFullscreen.current && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
      setHidden(false)
    } else onExit()
  }

  function reorder(direction: -1 | 1) {
    const selected = new Set(selectedSlides.length ? selectedSlides : [frame?.id])
    const order = [...allSlides]
    const indices = order.map((item, index) => selected.has(item.id) ? index : -1).filter(index => index >= 0)
    if (direction === 1) indices.reverse()
    for (const at of indices) {
      const neighbor = order[at + direction]
      if (neighbor && !selected.has(neighbor.id)) [order[at], order[at + direction]] = [neighbor, order[at]!]
    }
    onUpdate(order.map((item, index) => ({ ...item, slide_order: index })))
  }
  function insertLayout(layout: Parameters<typeof cloneLayout>[0], sharedTemplate = false) {
    const { items, frame } = cloneLayout(layout)
    if (!editor || board.objects.length + items.length > MAX_BOARD_OBJECTS) return false
    const last = board.objects.filter(item => item.kind === 'frame')
      .sort((a, b) => a.x + a.w - b.x - b.w).at(-1)
    const shiftX = (last ? last.x + last.w + 96 : 0) - frame.x
    const shiftY = (last?.y ?? 0) - frame.y
    // Bound edges outside the frame are stored in world coordinates.
    for (const item of items) {
      if (!item.frame && !item.anchor) { item.x += shiftX; item.y += shiftY }
    }
    frame.slide_template = sharedTemplate || undefined
    frame.slide_no_download = downloadRestricted || undefined
    frame.slide_skip = sharedTemplate || undefined
    frame.slide_order = sharedTemplate ? undefined : allSlides.length
    onUpdate([...allSlides.map((item, slide_order) => ({ ...item, slide_order })), ...items])
    if (!sharedTemplate) jump(frame.id)
    return true
  }

  function add(duplicate: boolean) {
    if (!editor || board.objects.length >= MAX_BOARD_OBJECTS) return
    if (duplicate && frame) {
      const title = slideTitle(frame) + ' copy'
      insertLayout({ id: frame.id, title, tag: 'Shared', frame: { ...frame, text: title }, objects: slideContents(frame, board.objects) })
    } else {
      const id = requestId()
      const title = 'Slide ' + (allSlides.length + 1)
      insertLayout({ id, title, tag: 'General',
        frame: { id, kind: 'frame', text: title, x: 0, y: 0, w: 960, h: 540 },
        objects: [] })
    }
  }

  function toggleSkip() {
    const targets = allSlides.filter(item => (selectedSlides.length ? selectedSlides.includes(item.id) : item.id === frame?.id))
    const skip = targets.some(item => !item.slide_skip)
    onUpdate(targets.map(item => ({ ...item, slide_skip: skip || undefined })))
  }

  function setReveal(object: CanvasObject, value: string) {
    const step = Math.max(0, Math.min(512, Number(value) || 0))
    const targets = object.group ? contents.filter(item => item.group === object.group) : [object]
    onUpdate(targets.map(item => ({ ...item, reveal_step: step || undefined })))
  }

  async function print() {
    if (!canDownload) return
    setPrinting(true)
    setAutoplay(false)
    // Wait for the printed deck's isolated previews, images, and fonts.
    const deadline = Date.now() + 12000
    await new Promise(resolve => window.setTimeout(resolve, 100))
    while (dialog.current?.querySelector('.frame-print-deck :is(.presentation-preview-status, [data-slide-loading])') && Date.now() < deadline) {
      await new Promise(resolve => window.setTimeout(resolve, 200))
    }
    await document.fonts.ready
    window.print()
    setPrinting(false)
  }

  async function exportDeck(format: 'pdf' | 'pptx') {
    if (!canDownload) return
    setAutoplay(false)
    setExportError('')
    const controller = new AbortController()
    exportAbort.current = controller
    const needsCapture = slides.some(slide => slideContents(slide, board.objects).some(item => item.kind === 'artifact'))
    let capture: Awaited<ReturnType<typeof openSlideCapture>> | undefined
    try {
      if (needsCapture) capture = await openSlideCapture()
      const pages: { data: string, aspect: number }[] = []
      for (const item of slides) {
        controller.signal.throwIfAborted()
        setExporting(item.id)
        const deadline = Date.now() + 15000
        await new Promise(resolve => window.setTimeout(resolve, 200))
        while ((!exportStage.current?.querySelector('[data-slide="' + item.id + '"]') ||
          exportStage.current.querySelector('.presentation-preview-status') ||
          exportStage.current.querySelector('[data-slide-loading]'))
          && Date.now() < deadline) {
          controller.signal.throwIfAborted()
          await new Promise(resolve => window.setTimeout(resolve, 200))
        }
        const element = exportStage.current?.querySelector<HTMLElement>('[data-slide="' + item.id + '"]')
        if (!element || element.matches('[data-slide-loading], [data-slide-failed]') || element.querySelector('.presentation-preview-status')) throw new Error('A slide preview could not load. Try exporting again.')
        await document.fonts.ready
        const data = capture ? await capture.capture(element) : await rasterizeSlide(element)
        pages.push({ data, aspect: item.w / item.h })
      }
      controller.signal.throwIfAborted()
      if (format === 'pdf') await writePdf(board.title, pages)
      else await writePowerPoint(board.title, pages)
    } catch (error) {
      if (!controller.signal.aborted) setExportError(error instanceof Error ? error.message : 'Could not export the deck.')
    } finally {
      capture?.close()
      exportAbort.current = undefined
      setExporting(undefined)
    }
  }

  async function publishDeck() {
    if (!published.allowed || saving || exporting || publishing) return
    // Publish only the explicitly rendered deck. Nested boards and discussions
    // must never contribute pixels, metadata, or live content to the snapshot.
    const snapshot = { ...board, objects: board.objects.filter(item => item.kind !== 'canvas' && item.kind !== 'thread') }
    const frames = orderedSlides(snapshot.objects)
    const sequence = frames.map(item => [0, ...revealSteps(slideContents(item, snapshot.objects))])
    if (sequence.reduce((total, steps) => total + steps.length, 0) > 128) {
      setExportError('Publish up to 128 slides and reveal steps at a time.')
      return
    }
    const controller = new AbortController()
    exportAbort.current = controller
    setAutoplay(false)
    setExportError('')
    setPublishing(snapshot)
    let capture: Awaited<ReturnType<typeof openSlideCapture>> | undefined
    try {
      if (frames.some(item => slideContents(item, snapshot.objects).some(object => object.kind === 'artifact'))) capture = await openSlideCapture()
      const deck: string[][] = []
      let bytes = 0
      for (const [at, item] of frames.entries()) {
        const pages: string[] = []
        for (const reveal of sequence[at]!) {
          controller.signal.throwIfAborted()
          setExporting(item.id)
          setPublicationStep(reveal)
          const deadline = Date.now() + 15000
          await new Promise(resolve => window.setTimeout(resolve, 200))
          const selector = '[data-slide="' + item.id + '"]'
          while ((!exportStage.current?.querySelector(selector) || exportStage.current.querySelector('.presentation-preview-status, [data-slide-loading]')) && Date.now() < deadline) {
            controller.signal.throwIfAborted()
            await new Promise(resolve => window.setTimeout(resolve, 200))
          }
          const element = exportStage.current?.querySelector<HTMLElement>(selector)
          if (!element || element.matches('[data-slide-loading], [data-slide-failed]') || element.querySelector('.presentation-preview-status')) throw Error('A slide preview could not load. Try publishing again.')
          await document.fonts.ready
          const data = capture ? await capture.capture(element) : await rasterizeSlide(element)
          bytes += data.length
          if (bytes > 31 * 1024 * 1024) throw Error('This published deck exceeds 32 MB. Use fewer slides or reveals.')
          pages.push(data)
        }
        deck.push(pages)
      }
      controller.signal.throwIfAborted()
      const response = await publicationRequest(board.id, session, 'POST', { version: snapshot.version, context_key: snapshot.context_key, deck: { slides: deck } }, controller.signal)
      if (response.status === 409) throw Error('The canvas changed during capture. Publish the updated presentation again.')
      if (response.status === 403) throw Error('Publishing requires management access to the canvas and every included HTML review.')
      if (!response.ok) throw Error('Could not publish the presentation. Check its size and your access.')
      const result = await response.json() as IssuedPublication
      setShareLink(result.origin + '/slides/' + result.id + '#' + result.token)
      publishedSlidesChanged()
    } catch (error) {
      if (!controller.signal.aborted) setExportError(error instanceof Error ? error.message : 'Could not publish the presentation.')
    } finally {
      capture?.close()
      exportAbort.current = undefined
      setExporting(undefined)
      setPublishing(undefined)
      setPublicationStep(0)
    }
  }

  const exportFrame = orderedSlides((publishing ?? board).objects).find(item => item.id === exporting)
  const label = frame ? slideTitle(frame) + ', slide ' + (index + 1) + ' of ' + slides.length : 'No active slides'
  return <dialog ref={dialog} className="canvas-presentation frame-presentation" aria-label="Frame presentation"
    data-controls-hidden={hidden || undefined} onCancel={event => { event.preventDefault(); dismiss() }}
    onKeyDown={event => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey ||
        event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return
      if (event.key.toLowerCase() === 'k') { event.preventDefault(); setLaserActive(value => !value) }
      else if (event.key.toLowerCase() === 'h') { event.preventDefault(); toggleHidden() }
      else if (!navigationLocked && ['ArrowRight', 'PageDown', 'ArrowLeft', 'PageUp', 'Home', 'End'].includes(event.key)) {
        if (event.target instanceof Element && event.target.closest('.frame-slide-list')) return
        event.preventDefault()
        if (event.key === 'Home' && slides[0]) jump(slides[0].id)
        else if (event.key === 'End' && slides.at(-1)) jump(slides.at(-1)!.id)
        else if (event.key === 'ArrowRight' || event.key === 'PageDown') next()
        else back()
      }
    }}>
    {!!exportError && <p className="frame-export-error" role="alert">{exportError}<button className={buttonClass} onClick={() => setExportError('')} aria-label="Dismiss export error"><X /></button></p>}
    <div className="sr-only" role="status">{label}{steps.length ? ', reveal ' + stepIndex + ' of ' + steps.length : ''}</div>
    <div className="frame-stage-layout">
      {organizing && !hidden && <aside className="frame-organizer" aria-label="Slides">
        <div className="frame-organizer-header"><strong>Slides</strong><button className={buttonClass} aria-label="Close slide list" onClick={() => setOrganizing(false)}><X /></button></div>
        {editor && <div className="frame-organizer-actions">
          <button className={buttonClass} aria-label="Add slide" title="Add slide" onClick={() => add(false)}><Plus /></button>
          <button className={buttonClass} aria-label="Duplicate slide" title="Duplicate slide" disabled={!frame} onClick={() => add(true)}><Copy /></button>
          <button className={buttonClass} aria-label="Move slides up" title="Move slides up" onClick={() => reorder(-1)}><ArrowUp /></button>
          <button className={buttonClass} aria-label="Move slides down" title="Move slides down" onClick={() => reorder(1)}><ArrowDown /></button>
          <button className={buttonClass} aria-label="Toggle skip on selected slides" title="Skip or include slides" onClick={toggleSkip}><EyeOff /></button>
        </div>}
        {editor && <button className={buttonClass + ' frame-layout-open'} onClick={() => { setTemplatesOpen(value => !value); setNotesOpen(false); setEditReveals(false) }}>Layouts</button>}
        <ol className="frame-slide-list">
          {allSlides.map((item, at) => <li key={item.id}>
            <button type="button" data-current={item.id === frame?.id || undefined} data-selected={selectedSlides.includes(item.id) || undefined}
              disabled={navigationLocked} draggable={editor && !navigationLocked}
              onDragStart={event => {
                draggingSlides.current = selectedSlides.includes(item.id) ? selectedSlides : [item.id]
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', item.id)
              }}
              onDragOver={event => { if (draggingSlides.current.length) event.preventDefault() }}
              onDrop={event => {
                event.preventDefault()
                const ids = new Set(draggingSlides.current)
                draggingSlides.current = []
                if (ids.has(item.id)) return
                const moving = allSlides.filter(slide => ids.has(slide.id))
                const remaining = allSlides.filter(slide => !ids.has(slide.id))
                const target = remaining.findIndex(slide => slide.id === item.id)
                remaining.splice(Math.max(target, 0), 0, ...moving)
                onUpdate(remaining.map((slide, slide_order) => ({ ...slide, slide_order })))
              }}
              onDragEnd={() => { draggingSlides.current = [] }}
              onClick={event => {
                if (event.shiftKey) {
                  const from = allSlides.findIndex(item => item.id === (selectedSlides[0] ?? frame?.id))
                  setSelectedSlides(allSlides.slice(Math.min(at, from < 0 ? at : from), Math.max(at, from) + 1).map(item => item.id))
                } else { setSelectedSlides([item.id]); if (!item.slide_skip) jump(item.id) }
              }}>
              <FrameSlide board={board} frame={item} step={512} size={{ width: 156, height: 88 }} reads={reads} session={session} thumbnail onExit={onExit} onSnapshot={onSnapshot} />
              <span>{at + 1}. {slideTitle(item)} {item.slide_skip && <EyeOff size={14} aria-label="Skipped" />}</span>
            </button>
          </li>)}
        </ol>
      </aside>}
      <div className="presentation-stage" onTouchStart={event => { touch.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY } }}
        onTouchEnd={event => {
          const start = touch.current
          touch.current = undefined
          const point = event.changedTouches[0]
          if (!navigationLocked && start && point && Math.abs(point.clientX - start.x) > 70 && Math.abs(point.clientY - start.y) < 45) {
            if (point.clientX < start.x) next()
            else back()
          }
        }}>
        <div className="presentation-fit" ref={stage} data-laser={laserActive || undefined}
          onPointerDown={event => { if (laserCamera && event.button === 0) laser.point(event, laserCamera) }}
          onPointerMove={event => { if (laserCamera) laser.point(event, laserCamera) }}>
          {waiting ? <p>Waiting for admission</p> : frame ? <FrameSlide board={board} frame={frame} step={step} size={size} reads={reads} session={session}
            onExit={dismiss} onSnapshot={onSnapshot} /> : <p>All slides are skipped. Include a slide to start presenting.</p>}
          {laserCamera && !waiting && !exporting && <LaserLayer local={laser.laser} collaborators={participants} camera={laserCamera} />}
          {waiting && <div className="frame-session-notice" role="status">Waiting for the presenter to admit you.<button className={buttonClass} onClick={() => setFollow(undefined)}>Cancel</button></div>}
          {remote && !hidden && <div className="frame-session-notice">Following {personName(person)}<button className={buttonClass} onClick={() => setFollow(undefined)}>Stop</button></div>}
        </div>
        {reactionLog.length > 0 && <aside className="frame-reactions" aria-live="polite">{reactionLog.map(reaction =>
          <span key={reaction.id}>{reaction.name} {reaction.kind === 'hand' ? 'raised a hand' : reaction.kind === 'like' ? 'liked this slide' : 'applauded'}</span>)}</aside>}
      </div>
      {templatesOpen && editor && !hidden && <SlideTemplates board={board} frame={frame} user={session?.user.id ?? 'local'} insert={insertLayout} close={() => setTemplatesOpen(false)} />}
      {notesOpen && editor && !hidden && frame && <aside className="frame-notes">
        <div className="frame-organizer-header"><strong>Presenter notes</strong><button className={buttonClass} aria-label="Close presenter notes" onClick={() => setNotesOpen(false)}><X /></button></div>
        <p>Private to this browser.</p>
        <label>Text size <input type="range" min={12} max={32} value={notesSize} onChange={event => setNotesSize(Number(event.target.value))} /></label>
        <textarea aria-label="Private notes" value={notes.notes[frame.id] ?? ''} style={{ fontSize: notesSize }}
          onChange={event => notes.save(frame.id, event.target.value)} />
        {[...new Set((notes.notes[frame.id] ?? '').match(/https?:\/\/[^\s<>]+/g) ?? [])].map(url =>
          <a href={url} key={url} target="_blank" rel="noreferrer">{url}</a>)}
      </aside>}
      {editReveals && editor && !hidden && frame && <aside className="frame-notes" aria-label="Reveal sequence">
        <div className="frame-organizer-header"><strong>Reveal steps</strong><button className={buttonClass} aria-label="Close reveal editor" onClick={() => setEditReveals(false)}><X /></button></div>
        <p>Step 0 stays visible. Each higher step reveals its objects together.</p>
        {contents.filter((item, index) => !item.group || contents.findIndex(candidate => candidate.group === item.group) === index).map(item =>
          <label className="frame-reveal-row" key={item.id}><span>{item.group ? 'Group · ' : ''}{item.text || item.kind}</span>
            <input type="number" min={0} max={512} value={item.reveal_step ?? 0} onChange={event => setReveal(item, event.target.value)} /></label>)}
        <button className={buttonClass} onClick={() => setStep(0)}>Preview from start</button>
        <button className={buttonClass} onClick={() => setStep(finalStep)}>Show all objects</button>
      </aside>}
    </div>
    {hidden ? <button ref={revealControls} className={buttonClass + ' presentation-reveal'} aria-label="Show presentation controls" onClick={toggleHidden}><span><ChevronUp /></span></button> :
      <footer className="presentation-footer">
        <nav className="presentation-dock frame-dock" aria-label="Frame presentation controls">
          <button ref={exit} className={buttonClass + ' presentation-exit'} onClick={onExit} aria-label="Exit presentation"><X /><span>Exit</span></button>
          <button className={buttonClass} aria-label="Slides" aria-pressed={organizing} onClick={() => setOrganizing(value => !value)}><List /></button>
          <span className="presentation-divider" />
          <button className={buttonClass} aria-label="Back" disabled={navigationLocked || !stepIndex && index <= 0} onClick={back}><ChevronLeft /></button>
          <select aria-label="Jump to slide" value={frame?.id ?? ''} disabled={navigationLocked} onChange={event => jump(event.target.value)}>
            {slides.map((item, at) => <option value={item.id} key={item.id}>{at + 1} / {slides.length} · {slideTitle(item)}</option>)}
          </select>
          <button className={buttonClass} aria-label="Next" disabled={navigationLocked || !frame || index === slides.length - 1 && step >= finalStep} onClick={next}><ChevronRight /></button>
          {steps.length > 0 && <span className="frame-step" title="Reveal step">{stepIndex}/{steps.length}</span>}
          <button className={buttonClass} aria-label="Restart presentation" title="Restart presentation" disabled={navigationLocked} onClick={() => initialFrame && jump(initialFrame.id)}><RotateCcw /></button>
          <button className={buttonClass} aria-label={autoplay ? 'Pause autoplay' : 'Start autoplay'} title={autoplay ? 'Pause autoplay' : 'Start autoplay'} disabled={navigationLocked} onClick={() => setAutoplay(value => !value)}>{autoplay ? <Pause /> : <Play />}</button>
          <button className={buttonClass} disabled={!document.fullscreenEnabled} aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'} title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'} onClick={() => void toggleFullscreen()}>{fullscreen ? <Minimize /> : <Maximize />}</button>
          <button className={buttonClass} aria-label="Hide controls" title="Hide controls (H)" onClick={toggleHidden}><Eye /></button>
          {editor && <button className={buttonClass} aria-label="Presenter notes" title="Presenter notes" aria-pressed={notesOpen} onClick={() => { setEditReveals(false); setTemplatesOpen(false); setNotesOpen(value => !value) }}><ClipboardList /></button>}
          <details className="frame-options"><summary className={buttonClass}>More</summary>
            <div className="frame-options-panel">
              <label>Autoplay seconds <input type="number" min={1} max={120} value={interval} onChange={event => setIntervalSeconds(Math.max(1, Math.min(120, Number(event.target.value) || 1)))} /></label>
              {editor && <button className={buttonClass} onClick={() => { setNotesOpen(false); setTemplatesOpen(false); setEditReveals(value => !value) }}>Edit reveal steps</button>}
              {editor && <button className={buttonClass} aria-pressed={broadcast} disabled={navigationLocked} onClick={() => { setBroadcast(value => !value); setPair(undefined); setAdmission(false); setAdmitted([]); setSpotlight(false) }}>{broadcast ? 'End live presentation' : 'Start live presentation'}</button>}
              {editor && broadcast && <>
                <label className="frame-download-preference"><input type="checkbox" checked={admission} onChange={event => {
                  setAdmission(event.target.checked)
                  setAdmitted([])
                }} />Require admission</label>
                <label className="frame-download-preference"><input type="checkbox" checked={spotlight} onChange={event => setSpotlight(event.target.checked)} />Spotlight presentation</label>
                {admission && participants.filter(person => person.presentation_request === presenceId).map(person =>
                  <div className="frame-admission-row" key={person.session}><span>{personName(person)}</span>
                    <button className={buttonClass} onClick={() => setAdmitted(previous =>
                      previous.includes(person.session) ? previous.filter(id => id !== person.session) : [...previous.filter(id => participants.some(item => item.session === id)), person.session])}>
                      {admitted.includes(person.session) ? 'Remove' : 'Admit'}
                    </button></div>)}
                {participants.filter(person => person.hand_raised).map(person => <span key={person.session} className="frame-raised-hand"><Hand size={15} />{personName(person)}</span>)}
              </>}
              {editor && broadcast && <button className={buttonClass} onClick={() => setPair(value => value ? undefined : { key: requestId(), id: requestId() })}>{pairKey ? 'Disconnect phone remote' : 'Pair phone remote'}</button>}
              {pairLink && <div className="frame-pair">{pairQr && <img src={pairQr} alt="QR code to pair a phone remote" />}
                <span>Open on a phone with board access.</span><input aria-label="Pairing link" readOnly value={pairLink} onFocus={event => event.currentTarget.select()} />
              </div>}
              {published.allowed && <div className="frame-pair">
                <p>Publish a read-only snapshot of included slides. Live HTML requires tab capture. Web embeds appear as provider cards. The link expires after 30 days.</p>
                {saving && <p role="status">Wait for canvas changes to save before publishing.</p>}
                {published.publication && <p>Published snapshot active. Publishing again revokes the previous link.</p>}
                <button className={buttonClass} disabled={saving || !slides.length || !!exporting || !!publishing || printing} onClick={() => void publishDeck()}>{published.publication ? 'Replace published slides' : 'Publish slide link'}</button>
                {published.publication && <button className={buttonClass} disabled={!!publishing} onClick={() => {
                  void published.revoke().then(() => setShareLink('')).catch(error => setExportError(error.message))
                }}>Revoke slide link</button>}
                {published.publication && shareLink.includes('/slides/' + published.publication.id + '#') && <>
                  <label>Read-only slide link<input readOnly value={shareLink} onFocus={event => event.currentTarget.select()} /></label>
                  <button className={buttonClass} onClick={() => void navigator.clipboard.writeText(shareLink).catch(() => {})}>Copy link</button>
                  <label>Embed code<input readOnly value={'<iframe src="' + shareLink + '" title="Presentation" allowfullscreen></iframe>'} onFocus={event => event.currentTarget.select()} /></label>
                </>}
              </div>}
              <label>Follow live presenter <select value={follow ?? ''} disabled={broadcast} onChange={event => { setFollow(event.target.value || undefined); setAutoplay(false) }}>
                <option value="">Off</option>{participants.filter(person => person.presentation).map(person => <option key={person.session} value={person.session}>{personName(person)}</option>)}
              </select></label>
              <button className={buttonClass} aria-pressed={laserActive} title="Laser pointer (K)" onClick={() => setLaserActive(value => !value)}>{laserActive ? 'Turn off laser pointer' : 'Laser pointer'}</button>
              <div className="frame-organizer-actions">
                <button className={buttonClass} title="Like slide" aria-label="Like slide" onClick={() => onReaction({ id: requestId(), kind: 'like' })}><ThumbsUp /></button>
                <button className={buttonClass} title={handRaised ? 'Lower hand' : 'Raise hand'} aria-label={handRaised ? 'Lower hand' : 'Raise hand'} aria-pressed={handRaised} onClick={() => { if (!handRaised) onReaction({ id: requestId(), kind: 'hand' }); setHandRaised(value => !value) }}><Hand /></button>
                <button className={buttonClass} onClick={() => onReaction({ id: requestId(), kind: 'applause' })}>Applaud</button>
              </div>
              {editor && <label className="frame-download-preference"><input type="checkbox" checked={!downloadRestricted} onChange={event =>
                onUpdate(allSlides.map(item => ({ ...item, slide_no_download: !event.target.checked || undefined })))} />Allow viewers to export</label>}
              {!canDownload && <p>Downloads are disabled for this deck.</p>}
              <button className={buttonClass} disabled={!canDownload || printing || !!exporting || !slides.length} onClick={() => void exportDeck('pdf')}>Export PDF</button>
              {slides.some(slide => slideContents(slide, board.objects).some(item => item.kind === 'embed')) && <p className="canvas-property-caption">Web embeds appear as linked provider cards in exported decks.</p>}
              <button className={buttonClass} disabled={!canDownload || printing || !!exporting || !slides.length} onClick={() => void print()}>{printing ? 'Preparing deck…' : 'Print deck'}</button>
              <button className={buttonClass} disabled={!canDownload || printing || !!exporting || !slides.length} onClick={() => void exportDeck('pptx')}>Export PPTX</button>
            </div>
          </details>
        </nav>
      </footer>}
    {exportFrame && <div className="frame-export-stage" ref={exportStage} role="status" aria-label="Exporting presentation">
      <button className={buttonClass + ' frame-export-cancel'} onClick={() => exportAbort.current?.abort()} aria-label="Cancel export"><X /></button>
      <FrameSlide key={publishing ? exportFrame.id + '/' + publicationStep : exportFrame.id} board={publishing ?? board} frame={exportFrame} step={publishing ? publicationStep : 512} size={{ width: window.innerWidth - 48, height: window.innerHeight - 96 }}
        reads={reads} session={session} onSnapshot={onSnapshot} onExit={onExit} />
    </div>}
    {printing && <div className="frame-print-deck" aria-hidden="true">
      {slides.map(item => <div className="frame-print-page" key={item.id}>
        <FrameSlide board={board} frame={item} step={512} size={{ width: 960, height: 540 }} reads={reads} session={session} onSnapshot={onSnapshot} onExit={onExit} />
      </div>)}
    </div>}
  </dialog>
}

import { customIdentity, instanceName } from '../instance'
import { authorHeaders } from '../author-key'
import { boardReviewHeaders, draftStorageKey, drawingStorageKey, shared, shareHeaders } from './share'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { hostedWrite } from '../access/hosted-api'
import type { Session } from '../access/hosted-api'
import { requestId } from '../request-id'
import { confirmedCreation, useBoardDrafts } from './board-drafts'
import { drawingOnly, readDrawingDrafts, saveDrawingDrafts } from './drawing-drafts'
import { applyChanges, MAX_BOARD_OBJECTS, rebaseThread, sameObject, validBoard, validPresence } from './model'
import { initialImportEdit } from './import-board'
import type { Board, BoardEdit, CanvasObject, Change, Point, Presence } from './model'

const pollDelay = 2000
const presencePollDelay = 650
const presenceInterval = 160
const connectedPollDelay = 8000
const retryDelay = 2200
const streamRetryDelay = 8000
const maxStreamRetryDelay = 60000
const historyLimit = 60
const historyBudget = 64 * 1024 * 1024
const boardTimeout = 20000

function localWrite(id: string, path: string, payload: object, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(boardTimeout)
  return fetch(path, {
    method: 'POST',
    headers: { ...boardReviewHeaders(id), ...authorHeaders(), 'Content-Type': 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify(payload),
  })
}

// Snapshots serialize all objects, including those untouched by a save.
// Reuse their identities so a presence poll or a single edit cannot invalidate
// every expensive shape path or preview on a large board.
function reuseObjects(previous: Board | undefined, next: Board): Board {
  if (!previous) return next
  const old = new Map(previous.objects.map(object => [object.id, object]))
  const objects = next.objects.map(object => {
    const current = old.get(object.id)
    return current && (previous.version === next.version || sameObject(current, object)) ? current : object
  })
  return { ...next, objects: objects.length === previous.objects.length &&
    objects.every((object, index) => object === previous.objects[index]) ? previous.objects : objects }
}

export function useBoard(id: string, capture: boolean, session?: Session, onSessionEnded?: () => void,
  onAccessChanged?: () => void) {
  const api = '/api/boards/' + encodeURIComponent(id)
  const [{ board, savedImages }, setSnapshot] = useState<{ board?: Board, savedImages: Set<string> }>(() => ({ savedImages: new Set() }))
  const [participants, setParticipants] = useState<Presence[]>([])
  const [online, setOnline] = useState(true)
  const drafts = useBoardDrafts(draftStorageKey(id, session?.user.id))
  const [notice, setNotice] = useState('')
  const [access, setAccess] = useState('')
  const [pending, setPending] = useState(false)
  const [history, setHistory] = useState({ undo: 0, redo: 0 })
  const undo = useRef<BoardEdit[]>([])
  const redo = useRef<BoardEdit[]>([])
  const historySizes = useRef(new WeakMap<BoardEdit, number>())
  const base = useRef<Board>(undefined)
  const visible = useRef<Board>(undefined)
  const queue = useRef<BoardEdit[]>([])
  const recovery = useRef<BoardEdit[]>([])
  const [drawingRecovery, setDrawingRecovery] = useState(0)
  const [drawingStorageFailed, setDrawingStorageFailed] = useState(false)
  const drawingKey = drawingStorageKey(id, session?.user.id)
  const actor = session?.user.id ?? authorHeaders()['X-Scena-Author'] ?? ''
  const restoredDrawing = useRef(false)
  const wake = useRef(() => {})
  const [presenceId] = useState(requestId)
  const presence = useRef<Presence>({ session: presenceId })
  const sessionEnded = useEffectEvent(() => onSessionEnded?.())
  const accessChanged = useEffectEvent(() => onAccessChanged?.())

  function publish() {
    const current = base.current
    visible.current = current && {
      ...current,
      objects: queue.current.reduce((objects, patch) => applyChanges(objects, patch.changes), current.objects),
      background: queue.current.reduce((background, patch) => patch.background ? patch.background.after || undefined : background, current.background),
    }
    if (!capture && visible.current) drafts.recoverOrphans(visible.current)
    setSnapshot({ board: visible.current, savedImages: new Set(current?.objects.flatMap(object => object.image ?? [])) })
    setPending(queue.current.length > 0)
  }

  function persistDrawingQueue() {
    if (capture) return
    setDrawingRecovery(recovery.current.length)
    setDrawingStorageFailed(!saveDrawingDrafts(drawingKey, actor, base.current?.version ?? 0, queue.current, recovery.current))
  }

  function clearDrawingQueue() {
    recovery.current = []
    persistDrawingQueue()
  }

  function retainDrawingConflict(patch: BoardEdit) {
    if (drawingOnly(patch)) recovery.current.push(patch)
  }

  function downloadDrawingRecovery() {
    if (base.current?.role !== 'editor' || !recovery.current.length) return
    const data = JSON.stringify({ board: id, version: base.current.version, patches: recovery.current }, null, 2)
    const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = customIdentity ? 'unsaved-drawing-edits.json' : 'scena-unsaved-drawing-edits.json'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function write(path: string, payload: object, signal?: AbortSignal) {
    return session ? hostedWrite(path, session, payload, 'POST', signal, boardTimeout) : localWrite(id, path, payload, signal)
  }

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let timer = 0
    let source: EventSource | undefined
    let retryStreamAt = Infinity
    let streamDelay = streamRetryDelay
    let running = false
    let repeated = false
    let checkAccess = false
    let presenceTimer = 0
    let presenceReading = false
    let presencePending = false
    let presenceStarted = -Infinity
    let presenceKey = ''

    function publishParticipants(next: Presence[]) {
      const others = next.filter(person => person.session !== presenceId)
      const key = JSON.stringify(others)
      if (key !== presenceKey) {
        presenceKey = key
        setParticipants(others)
      }
    }

    function connected() {
      return source?.readyState === EventSource.OPEN
    }

    function schedulePresence() {
      if (capture || signal.aborted || !base.current) return
      if (presenceReading) {
        presencePending = true
        return
      }
      clearTimeout(presenceTimer)
      presenceTimer = window.setTimeout(syncPresence, Math.max(0, presenceStarted + presenceInterval - performance.now()))
    }

    async function syncPresence() {
      if (signal.aborted || !base.current) return
      presenceReading = true
      presenceStarted = performance.now()
      try {
        const response = await fetch(api + '/presence', {
          headers: shareHeaders(id), cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        })
        if ([401, 403, 404].includes(response.status)) {
          if (!signal.aborted) {
            publishParticipants([])
            revalidate()
          }
          return
        }
        if (!response.ok) return
        const next: unknown = await response.json()
        if (!signal.aborted && base.current && Array.isArray(next) && next.every(validPresence)) {
          publishParticipants(next)
        }
      } catch {
        // Keep the last presence on a transport failure and retry independently.
      } finally {
        presenceReading = false
        if (!signal.aborted && base.current) {
          if (presencePending) schedulePresence()
          else presenceTimer = window.setTimeout(syncPresence, connected() ? connectedPollDelay : presencePollDelay)
        }
        presencePending = false
      }
    }

    function deny(status: number) {
      drafts.clear()
      if (status === 401) {
        if (base.current || restoredDrawing.current) {
          recovery.current.push(...queue.current.filter(drawingOnly))
          queue.current = []
          persistDrawingQueue()
        } else {
          const saved = readDrawingDrafts(drawingKey, actor)
          if (saved) {
            recovery.current = [...saved.conflicts, ...saved.pending]
            restoredDrawing.current = true
            setDrawingRecovery(recovery.current.length)
            setDrawingStorageFailed(!saveDrawingDrafts(drawingKey, actor, saved.version, [], recovery.current))
          }
        }
      } else {
        queue.current = []
        clearDrawingQueue()
      }
      base.current = undefined
      publishParticipants([])
      publish()
      setAccess(status === 401 ? 'Sign in to open this canvas.' : shared ? 'Canvas access unavailable. Ask the owner for a fresh full share link.' : 'This canvas is unavailable.')
      if (status === 401) sessionEnded()
    }

    async function snapshot() {
      const response = await fetch(api, { headers: { ...boardReviewHeaders(id), ...authorHeaders() }, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(boardTimeout)]) })
      if (signal.aborted) return
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        deny(response.status)
        return
      }
      if (!response.ok) throw Error('Canvas unavailable')
      const next: unknown = await response.json()
      if (!validBoard(next) || next.id !== id) throw Error('Canvas unavailable')
      if (signal.aborted) return
      const initial = !base.current
      if (!capture && next.role === 'viewer') {
        drafts.clear()
        queue.current = []
      } else if (!capture) {
        drafts.restore(next)
      }
      base.current = reuseObjects(base.current, next)
      if (!capture) {
        if (next.role !== 'editor') {
          // A commenter may still finish an in-memory thread post, but must
          // never recover a drawing edit after the drawing grant is revoked.
          queue.current = queue.current.filter(patch => !patch.background && patch.changes.every(change =>
            (change.before?.kind ?? change.after?.kind) === 'thread'))
          clearDrawingQueue()
        } else if (!restoredDrawing.current) {
          const saved = readDrawingDrafts(drawingKey, actor)
          if (saved) {
            recovery.current = saved.conflicts
            if (saved.version <= next.version) queue.current.push(...saved.pending)
            else recovery.current.push(...saved.pending)
          }
          persistDrawingQueue()
        }
        restoredDrawing.current = true
      }
      if (initial) {
        const imported = !capture && initialImportEdit(next)
        if (imported) { undo.current = [imported]; setHistory({ undo: 1, redo: 0 }) }
        publishParticipants(next.presence)
        schedulePresence()
      }
      publish()
      setAccess('')
      // A successful poll confirms access before we retry a terminal stream failure.
      if (source?.readyState === EventSource.CLOSED && performance.now() >= retryStreamAt) connectStream()
    }

    async function sync() {
      if (signal.aborted) return
      if (running) {
        repeated = true
        return
      }
      running = true
      clearTimeout(timer)
      let delay = connected() ? connectedPollDelay : pollDelay
      try {
        if (!base.current || !queue.current.length || checkAccess) {
          checkAccess = false
          await snapshot()
        }
        for (let patch = queue.current[0]; patch && base.current; patch = queue.current[0]) {
          const current = base.current
          const objects = new Map(current.objects.map(object => [object.id, object]))
          const rebased = patch.changes.map(change => {
            const latest = objects.get(change.id)
            if (sameObject(latest, change.after) || confirmedCreation(change, latest)) return { ...change, before: latest, after: latest }
            if (change.threadIntent !== 'move' && sameObject(latest, change.before)) return change
            return rebaseThread(change, objects)
          })
          const applicable = rebased.flatMap(change => change && !sameObject(change.before, change.after) ? [change] : [])
          const currentBackground = current.background ?? ''
          const background = patch.background && currentBackground !== patch.background.after ? patch.background : undefined
          const conflicted = rebased.some(change => !change) || !!background && currentBackground !== background.before
          if (conflicted || !applicable.length && !background) {
            queue.current.shift()
            drafts.finish(patch.changes, conflicted)
            if (conflicted) {
              retainDrawingConflict(patch)
              setNotice(patch.background ? 'Someone changed the canvas background. Your overlapping edit was skipped.' : 'Someone changed the same objects. Your overlapping edit was skipped.')
            }
            persistDrawingQueue()
            publish()
            continue
          }
          const response = await write(api, {
            version: current.version,
            background: background?.after,
            put: applicable.flatMap(change => change.after ? [change.after] : []),
            remove: applicable.flatMap(change => change.after ? [] : [change.id]),
          }, signal)
          if (response.status === 409) {
            await snapshot()
            continue
          }
          if (response.status === 401) {
            deny(response.status)
            break
          }
          // A missing artifact can reject one edit even when the board remains accessible.
          // Only a failed board read establishes revocation in that case.
          if ([400, 403, 404, 413, 422].includes(response.status)) {
            drafts.finish(patch.changes, true)
            queue.current.shift()
            retainDrawingConflict(patch)
            persistDrawingQueue()
            const addedCanvas = applicable.some(change => change.after?.kind === 'canvas' && !change.before)
            setNotice(addedCanvas && response.status === 400 ? 'Could not add this canvas. Check for a circular link.' :
              response.status === 422 ? 'Manage access to the artifact before adding it to this canvas.' : response.status === 403 ? 'Your canvas access changed.' : `${instanceName} could not save this edit.`)
            await snapshot()
            continue
          }
          if (!response.ok) throw Error('Canvas write failed')
          const next: unknown = await response.json()
          if (!validBoard(next) || next.id !== id) throw Error('Canvas unavailable')
          drafts.finish(patch.changes)
          queue.current.shift()
          base.current = reuseObjects(base.current, next)
          persistDrawingQueue()
          publish()
        }
        setOnline(true)
      } catch {
        if (!signal.aborted) setOnline(false)
        delay = retryDelay
      } finally {
        running = false
        if (!signal.aborted && (!capture || !base.current)) timer = window.setTimeout(sync, repeated ? 0 : delay)
        repeated = false
      }
    }

    wake.current = () => void sync()
    function reconnect() {
      void sync()
      schedulePresence()
    }
    function revalidate() {
      checkAccess = true
      accessChanged()
      void sync()
    }
    function connectStream() {
      retryStreamAt = Infinity
      source = new EventSource(api + '/events')
      source.onopen = () => {
        streamDelay = streamRetryDelay
        schedulePresence()
      }
      source.onmessage = wake.current
      source.addEventListener('presence', schedulePresence)
      source.addEventListener('access', () => {
        revalidate()
        schedulePresence()
      })
      source.addEventListener('revoked', revalidate)
      source.onerror = () => {
        // EventSource retries CONNECTING itself. A refused stream (e.g. 429) closes permanently.
        if (source?.readyState === EventSource.CLOSED) {
          retryStreamAt = performance.now() + streamDelay * (0.5 + Math.random() / 2)
          streamDelay = Math.min(streamDelay * 2, maxStreamRetryDelay)
        }
        reconnect()
      }
    }
    if (!capture && !shared) connectStream()
    window.addEventListener('online', reconnect)
    void sync()
    return () => {
      source?.close()
      window.removeEventListener('online', reconnect)
      wake.current = () => {}
      controller.abort()
      clearTimeout(timer)
      clearTimeout(presenceTimer)
    }
  }, [api, capture, id, presenceId, session])

  useEffect(() => {
    if (capture || !board?.role) return
    const path = api + '/presence'
    const controller = new AbortController()
    let busy = false
    let previous = ''
    let sentAt = 0
    const sync = async () => {
      const text = JSON.stringify(presence.current)
      if (busy || text === previous && Date.now() - sentAt < 2500) return
      busy = true
      try {
        const response = await write(path, presence.current, controller.signal)
        if (response.ok) {
          previous = text
          sentAt = Date.now()
        }
      } catch {
        // The periodic retry reconnects presence independently of canvas edits.
      } finally {
        busy = false
      }
    }
    const timer = window.setInterval(sync, presenceInterval)
    void sync()
    function leave() {
      void fetch(path, {
        method: 'POST',
        headers: {
          ...shareHeaders(id),
          'Content-Type': 'application/json',
          ...(session ? { 'X-Scena-CSRF': session.csrf_token } : {}),
        },
        keepalive: true,
        body: JSON.stringify({ session: presenceId, leave: true }),
      }).catch(() => {})
    }
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      controller.abort()
      clearInterval(timer)
      leave()
    }
  }, [api, board?.role, capture, presenceId, session])

  function submit(patch: BoardEdit) {
    if (!patch.changes.length && !patch.background) return
    setNotice('')
    drafts.track(patch.changes)
    queue.current.push(patch)
    persistDrawingQueue()
    publish()
    wake.current()
  }

  function applyEdit(changes: Change[], record: boolean, background?: BoardEdit['background']) {
    changes = changes.filter(change => !sameObject(change.before, change.after))
    if ((changes.length || background) && record) {
      const latest = changes.length === 1 && !background ? changes[0] : undefined
      const lastEntry = undo.current.at(-1)
      const created = lastEntry?.changes.length === 1 && !lastEntry.background ? lastEntry.changes[0] : undefined
      const completingText = latest?.after && created?.after && !created.before &&
        latest.id === created.id && (latest.after.kind === 'note' || latest.after.kind === 'text') &&
        !created.after.text && sameObject(latest.before, created.after)
      undo.current = completingText && latest
        ? [...undo.current.slice(0, -1), { changes: [{ ...latest, before: undefined }] }]
        : [...undo.current.slice(1 - historyLimit), { changes, background }]
      // Keep ordinary edits at the existing 60-entry limit, while retaining
      // at least the newest edit when a large board edit consumes the budget.
      let bytes = 0
      for (const entry of undo.current) {
        let size = historySizes.current.get(entry)
        if (size === undefined) {
          size = JSON.stringify(entry).length * 2
          historySizes.current.set(entry, size)
        }
        bytes += size
      }
      while (undo.current.length > 1 && bytes > historyBudget) {
        bytes -= historySizes.current.get(undo.current.shift()!) ?? 0
      }
      redo.current = []
      setHistory({ undo: undo.current.length, redo: 0 })
    }
    submit({ changes, background })
  }

  function updateBackground(after: string) {
    if (visible.current?.role !== 'editor') return
    const before = visible.current.background ?? ''
    if (before !== after) applyEdit([], true, { before, after })
  }

  function update(put: CanvasObject[], remove: string[] = [], record = true, background?: string) {
    const beforeBackground = visible.current?.background ?? ''
    const objects = new Map(visible.current?.objects.map(object => [object.id, object]))
    const count = objects.size + put.filter(object => !objects.has(object.id)).length - remove.filter(id => objects.has(id)).length
    if (count > MAX_BOARD_OBJECTS) {
      setNotice('This canvas has reached its 4,096-object limit.')
      return
    }
    applyEdit([
      ...put.map(after => {
        const before = objects.get(after.id)
        const threadIntent = !record && before?.kind === 'thread' && after.kind === 'thread'
          ? (after.messages?.length ?? 0) > (before.messages?.length ?? 0) ? 'append' as const
            : before.resolved !== after.resolved ? 'resolve' as const : undefined
          : undefined
        return { id: after.id, before, after, threadIntent }
      }),
      ...remove.map(id => ({ id, before: objects.get(id), after: undefined })),
    ], record, background !== undefined && background !== beforeBackground && visible.current?.role === 'editor' ? { before: beforeBackground, after: background } : undefined)
  }

  function moveThread(before: CanvasObject, position: Point) {
    if (visible.current?.role !== 'editor' || before.x === position.x && before.y === position.y) return
    const objects = new Map(visible.current.objects.map(object => [object.id, object]))
    const change = rebaseThread({ id: before.id, before, after: { ...before, ...position }, threadIntent: 'move' }, objects)
    if (change) applyEdit([change], true)
    else reportConflict()
  }

  function travel(direction: 'undo' | 'redo') {
    if (visible.current?.role !== 'editor') return
    const back = direction === 'undo'
    const source = back ? undo.current : redo.current
    const target = back ? redo.current : undo.current
    const objects = new Map(visible.current.objects.map(object => [object.id, object]))
    const edit = source.pop()
    if (!edit) return
    const patch = edit.changes.map(change => {
      const edit = back ? { ...change, before: change.after, after: change.before } : change
      if (edit.threadIntent === 'move') return rebaseThread(edit, objects)
      return sameObject(objects.get(edit.id), edit.before) ? edit : undefined
    })
    const background = edit.background && (back ? { before: edit.background.after, after: edit.background.before } : edit.background)
    if (patch.every((change): change is Change => change !== undefined) && (!background || background.before === (visible.current.background ?? ''))) {
      target.push(edit)
      submit({ changes: patch.filter(change => !sameObject(change.before, change.after)), background })
    } else {
      setNotice('Someone changed these objects since your edit.')
    }
    setHistory({ undo: undo.current.length, redo: redo.current.length })
  }

  function reportConflict() {
    setNotice('Someone changed these objects during your edit.')
  }

  return {
    hasQueuedEdits: () => queue.current.length > 0,
    board, savedImages, online, pending, access, notice, history, update, updateBackground, moveThread, travel, presenceId, participants, refresh: () => wake.current(),
    parkPin: drafts.parkPin, finishPin: drafts.finishPin, checkPin: drafts.checkPin,
    editDraft: drafts.edit, clearSubmitted: drafts.clearSubmitted, readDraft: drafts.readEdit,
    drafts: drafts.recovered, dismissDraft: drafts.dismiss, recover: drafts.recover,
    setNotice, reportConflict, pendingDrawing: queue.current.some(drawingOnly), drawingRecovery, drawingStorageFailed, downloadDrawingRecovery, discardDrawingRecovery: clearDrawingQueue,
    announce: (data: Omit<Presence, 'session'>) => { presence.current = { ...data, session: presenceId } },
  }
}

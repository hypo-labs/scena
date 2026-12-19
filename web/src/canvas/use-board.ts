import { authorHeaders } from '../author-key'
import { boardReviewHeaders, draftStorageKey, shared, shareHeaders } from './share'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { hostedWrite } from '../access/hosted-api'
import type { Session } from '../access/hosted-api'
import { requestId } from '../request-id'
import { confirmedCreation, useBoardDrafts } from './board-drafts'
import { applyChanges, rebaseThread, sameObject, validBoard, validPresence } from './model'
import type { Board, CanvasObject, Change, Point, Presence } from './model'

const pollDelay = 2000
const presencePollDelay = 650
const presenceInterval = 160
const connectedPollDelay = 8000
const retryDelay = 2200
const historyLimit = 60

function localWrite(id: string, path: string, payload: object, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(5000)
  return fetch(path, {
    method: 'POST',
    headers: { ...boardReviewHeaders(id), ...authorHeaders(), 'Content-Type': 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify(payload),
  })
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
  const undo = useRef<Change[][]>([])
  const redo = useRef<Change[][]>([])
  const base = useRef<Board>(undefined)
  const visible = useRef<Board>(undefined)
  const queue = useRef<Change[][]>([])
  const wake = useRef(() => {})
  const [presenceId] = useState(requestId)
  const presence = useRef<Presence>({ session: presenceId })
  const sessionEnded = useEffectEvent(() => onSessionEnded?.())
  const accessChanged = useEffectEvent(() => onAccessChanged?.())

  function publish() {
    const current = base.current
    visible.current = current && {
      ...current,
      objects: queue.current.reduce(applyChanges, current.objects),
    }
    if (!capture && visible.current) drafts.recoverOrphans(visible.current)
    setSnapshot({ board: visible.current, savedImages: new Set(current?.objects.flatMap(object => object.image ?? [])) })
    setPending(queue.current.length > 0)
  }

  function write(path: string, payload: object, signal?: AbortSignal) {
    return session ? hostedWrite(path, session, payload, 'POST', signal) : localWrite(id, path, payload, signal)
  }

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let timer = 0
    let source: EventSource | undefined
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
      queue.current = []
      base.current = undefined
      publishParticipants([])
      publish()
      setAccess(status === 401 ? 'Sign in to open this board.' : shared ? 'Board access unavailable. Ask the owner for a fresh full share link.' : 'This board is unavailable.')
      if (status === 401) sessionEnded()
    }

    async function snapshot() {
      const response = await fetch(api, { headers: { ...boardReviewHeaders(id), ...authorHeaders() }, cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
      if (signal.aborted) return
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        deny(response.status)
        return
      }
      if (!response.ok) throw Error('Board unavailable')
      const next: unknown = await response.json()
      if (!validBoard(next) || next.id !== id) throw Error('Board unavailable')
      if (signal.aborted) return
      const initial = !base.current
      if (!capture && next.role === 'viewer') {
        drafts.clear()
        queue.current = []
      } else if (!capture) {
        drafts.restore(next)
      }
      base.current = next
      if (initial) {
        publishParticipants(next.presence)
        schedulePresence()
      }
      publish()
      setAccess('')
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
          const rebased = patch.map(change => {
            const latest = objects.get(change.id)
            if (sameObject(latest, change.after) || confirmedCreation(change, latest)) return { ...change, before: latest, after: latest }
            if (change.threadIntent !== 'move' && sameObject(latest, change.before)) return change
            return rebaseThread(change, objects)
          })
          const applicable = rebased.flatMap(change => change && !sameObject(change.before, change.after) ? [change] : [])
          const conflicted = rebased.some(change => !change)
          if (conflicted || !applicable.length) {
            queue.current.shift()
            drafts.finish(patch, conflicted)
            if (conflicted) setNotice('Someone changed the same objects. Your overlapping edit was skipped.')
            publish()
            continue
          }
          const response = await write(api, {
            version: current.version,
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
            drafts.finish(patch, true)
            queue.current.shift()
            const addedCanvas = applicable.some(change => change.after?.kind === 'canvas' && !change.before)
            setNotice(addedCanvas && response.status === 400 ? 'Could not add this canvas. Check for a circular link.' :
              response.status === 403 ? 'Your board access changed.' : 'Scena could not save this edit.')
            await snapshot()
            continue
          }
          if (!response.ok) throw Error('Board write failed')
          const next: unknown = await response.json()
          if (!validBoard(next) || next.id !== id) throw Error('Board unavailable')
          drafts.finish(patch)
          queue.current.shift()
          base.current = next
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
    if (!capture && !shared) {
      source = new EventSource(api + '/events')
      source.onopen = schedulePresence
      source.onmessage = wake.current
      source.addEventListener('presence', schedulePresence)
      source.addEventListener('access', () => {
        revalidate()
        schedulePresence()
      })
      source.addEventListener('revoked', revalidate)
      source.onerror = reconnect
    }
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

  function submit(patch: Change[]) {
    if (!patch.length) return
    setNotice('')
    drafts.track(patch)
    queue.current.push(patch)
    publish()
    wake.current()
  }

  function applyEdit(changes: Change[], record: boolean) {
    changes = changes.filter(change => !sameObject(change.before, change.after))
    if (changes.length && record) {
      const latest = changes.length === 1 ? changes[0] : undefined
      const lastEntry = undo.current.at(-1)
      const created = lastEntry?.length === 1 ? lastEntry[0] : undefined
      const completingText = latest?.after && created?.after && !created.before &&
        latest.id === created.id && (latest.after.kind === 'note' || latest.after.kind === 'text') &&
        !created.after.text && sameObject(latest.before, created.after)
      undo.current = completingText && latest
        ? [...undo.current.slice(0, -1), [{ ...latest, before: undefined }]]
        : [...undo.current.slice(1 - historyLimit), changes]
      redo.current = []
      setHistory({ undo: undo.current.length, redo: 0 })
    }
    submit(changes)
  }

  function update(put: CanvasObject[], remove: string[] = [], record = true) {
    const objects = new Map(visible.current?.objects.map(object => [object.id, object]))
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
    ], record)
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
    const changes = source.pop()
    if (!changes) return
    const patch = changes.map(change => {
      const edit = back ? { ...change, before: change.after, after: change.before } : change
      if (edit.threadIntent === 'move') return rebaseThread(edit, objects)
      return sameObject(objects.get(edit.id), edit.before) ? edit : undefined
    })
    if (patch.every((change): change is Change => change !== undefined)) {
      target.push(changes)
      submit(patch.filter(change => !sameObject(change.before, change.after)))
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
    board, savedImages, online, pending, access, notice, history, update, moveThread, travel, presenceId, participants, refresh: () => wake.current(),
    parkPin: drafts.parkPin, finishPin: drafts.finishPin, checkPin: drafts.checkPin,
    editDraft: drafts.edit, clearSubmitted: drafts.clearSubmitted, readDraft: drafts.readEdit,
    drafts: drafts.recovered, dismissDraft: drafts.dismiss, recover: drafts.recover,
    setNotice, reportConflict,
    announce: (data: Omit<Presence, 'session'>) => { presence.current = { ...data, session: presenceId } },
  }
}

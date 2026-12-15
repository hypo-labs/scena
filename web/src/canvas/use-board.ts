import { draftStorageKey, shared, shareHeaders } from './share'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { hostedWrite } from '../access/hosted-api'
import type { Session } from '../access/hosted-api'
import { requestId } from '../request-id'
import { applyChanges, rebaseThread, sameObject, validBoard } from './model'
import type { Board, CanvasObject, Change, Presence } from './model'

const pollDelay = 650
const retryDelay = 2200
const historyLimit = 60

function localWrite(path: string, payload: object, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(5000)
  return fetch(path, {
    method: 'POST',
    headers: { ...shareHeaders(), 'Content-Type': 'application/json' },
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify(payload),
  })
}

export function useBoard(id: string, capture: boolean, session?: Session, onSessionEnded?: () => void) {
  const api = '/api/boards/' + encodeURIComponent(id)
  const [{ board, savedImages }, setSnapshot] = useState<{ board?: Board, savedImages: Set<string> }>(() => ({ savedImages: new Set() }))
  const [online, setOnline] = useState(true)
  const draftKey = draftStorageKey(session?.user.id)
  const [drafts, setDrafts] = useState<string[]>(() => {
    try {
      const saved: unknown = JSON.parse(sessionStorage.getItem(draftKey) ?? '[]')
      return Array.isArray(saved) && saved.every(item => typeof item === 'string') ? saved : []
    } catch { return [] }
  })
  useEffect(() => {
    try {
      if (drafts.length) sessionStorage.setItem(draftKey, JSON.stringify(drafts))
      else sessionStorage.removeItem(draftKey)
    } catch { /* Keep the in-memory copy when tab storage is unavailable. */ }
  }, [draftKey, drafts])
  function keepText(patch: Change[]) {
    const text = patch.flatMap(({ before, after }) => {
      if (after?.kind === 'thread') {
        return after.messages?.slice(before?.messages?.length ?? 0).map(message => message.text) ?? []
      }
      if ((after?.kind === 'note' || after?.kind === 'text') && after.text && after.text !== before?.text) return [after.text]
      return []
    })
    if (text.length) setDrafts(previous => [...previous, ...text])
  }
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

  function publish() {
    const current = base.current
    visible.current = current && {
      ...current,
      objects: queue.current.reduce(applyChanges, current.objects),
    }
    setSnapshot({ board: visible.current, savedImages: new Set(current?.objects.flatMap(object => object.image ?? [])) })
    setPending(queue.current.length > 0)
  }

  function write(path: string, payload: object, signal?: AbortSignal) {
    return session ? hostedWrite(path, session, payload, 'POST', signal) : localWrite(path, payload, signal)
  }

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    let timer = 0
    let source: EventSource | undefined
    let running = false
    let repeated = false

    function deny(status: number) {
      queue.current.forEach(keepText)
      queue.current = []
      base.current = undefined
      publish()
      setAccess(status === 401 ? 'Sign in to open this board.' : 'This board is unavailable.')
      if (status === 401) sessionEnded()
    }

    async function snapshot() {
      const response = await fetch(api, { headers: shareHeaders(), cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        deny(response.status)
        return
      }
      if (!response.ok) throw Error('Board unavailable')
      const next: unknown = await response.json()
      if (!validBoard(next) || next.id !== id) throw Error('Board unavailable')
      base.current = next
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
      let delay = source?.readyState === EventSource.OPEN ? 8000 : pollDelay
      try {
        if (!base.current || !queue.current.length) await snapshot()
        for (let patch = queue.current[0]; patch && base.current; patch = queue.current[0]) {
          const current = base.current
          const objects = new Map(current.objects.map(object => [object.id, object]))
          const rebased = patch.map(change => {
            const latest = objects.get(change.id)
            if (sameObject(latest, change.after)) return { ...change, before: latest, after: latest }
            if (sameObject(latest, change.before)) return change
            return rebaseThread(change, latest)
          })
          const applicable = rebased.flatMap(change => change && !sameObject(change.before, change.after) ? [change] : [])
          const conflicted = rebased.some(change => !change)
          if (conflicted || !applicable.length) {
            queue.current.shift()
            if (conflicted) keepText(patch)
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
          if (response.status === 401 || response.status === 404) {
            deny(response.status)
            break
          }
          if ([400, 403, 413, 422].includes(response.status)) {
            keepText(patch)
            queue.current.shift()
            setNotice(response.status === 403 ? 'Your board access changed.' : 'Scena could not save this edit.')
            await snapshot()
            continue
          }
          if (!response.ok) throw Error('Board write failed')
          const next: unknown = await response.json()
          if (!validBoard(next) || next.id !== id) throw Error('Board unavailable')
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
    if (!capture && !shared) {
      source = new EventSource(api + '/events')
      source.onmessage = wake.current
      source.addEventListener('revoked', wake.current)
      source.onerror = wake.current
    }
    window.addEventListener('online', wake.current)
    void sync()
    return () => {
      source?.close()
      window.removeEventListener('online', wake.current)
      wake.current = () => {}
      controller.abort()
      clearTimeout(timer)
    }
  }, [api, capture, id, session])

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
    const timer = window.setInterval(sync, 160)
    void sync()
    function leave() {
      void fetch(path, {
        method: 'POST',
        headers: {
          ...shareHeaders(),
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
    }
  }, [api, board?.role, capture, presenceId, session])

  function submit(patch: Change[]) {
    if (!patch.length) return
    setNotice('')
    queue.current.push(patch)
    publish()
    wake.current()
  }

  function update(put: CanvasObject[], remove: string[] = [], record = true) {
    const objects = new Map(visible.current?.objects.map(object => [object.id, object]))
    const changes: Change[] = [
      ...put.map(after => {
        const before = objects.get(after.id)
        const threadIntent = !record && before?.kind === 'thread' && after.kind === 'thread'
          ? (after.messages?.length ?? 0) > (before.messages?.length ?? 0) ? 'append' as const : 'resolve' as const
          : undefined
        return { id: after.id, before, after, threadIntent }
      }),
      ...remove.map(id => ({ id, before: objects.get(id), after: undefined })),
    ].filter(change => !sameObject(change.before, change.after))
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

  function travel(direction: 'undo' | 'redo') {
    if (visible.current?.role !== 'editor') return
    const back = direction === 'undo'
    const source = back ? undo.current : redo.current
    const target = back ? redo.current : undo.current
    const objects = new Map(visible.current.objects.map(object => [object.id, object]))
    const changes = source.pop()
    if (!changes) return
    const patch = back ? changes.map(change => ({ id: change.id, before: change.after, after: change.before })) : changes
    if (patch.every(change => sameObject(objects.get(change.id), change.before))) {
      target.push(changes)
      submit(patch)
    } else {
      setNotice('Someone changed these objects since your edit.')
    }
    setHistory({ undo: undo.current.length, redo: redo.current.length })
  }

  return {
    board, savedImages, online, pending, access, notice, history, update, travel, presenceId,
    drafts, dismissDraft: () => setDrafts(previous => previous.slice(1)),
    recover: (text: string) => setDrafts(previous => [...previous, text]),
    setNotice, reportConflict: () => setNotice('Someone changed these objects during your edit.'),
    announce: (data: Omit<Presence, 'session'>) => { presence.current = { ...data, session: presenceId } },
  }
}

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { authenticated, hostedWrite, validCapabilities, validRole } from '../access/hosted-api'
import type { Capabilities, Role, Session } from '../access/hosted-api'
import { isRecord, validTarget } from '../preview/preview-protocol'
import { discardGuestSession, guest, guestHeaders } from './guest-access'
import type { Target } from '../preview/preview-protocol'

export type Actor = { role: 'author' | 'agent' | 'reviewer', name?: string, invite_id?: string }
export const actorRoles: Record<Actor['role'], string> = { author: 'Author', agent: 'Agent', reviewer: 'Reviewer' }

export type Thread = {
  thread: string
  lifecycle: 'open' | 'resolved'
  body: string
  original_target: Target
  current_target: Target
  original_revision: string
  current_revision: string
  created_at: string
  updated_at: string
  replies: Reply[]
  actor?: Actor
  status_actor?: Actor
  status_version?: number
}
export type Reply = { id: string, body: string, created_at: string, actor?: Actor }

export type Snapshot = {
  review: string
  revision: string
  preview: string
  version: number
  source_status: 'available' | 'invalid' | 'unavailable'
  threads: Thread[]
  title?: string
  role?: Role
  capabilities?: Capabilities
}

function validActor(value: unknown): value is Actor | undefined {
  return value === undefined || (isRecord(value) &&
    (value.role === 'author' || value.role === 'agent' || value.role === 'reviewer') &&
    (value.name === undefined || typeof value.name === 'string'))
}

export function validReply(value: unknown): value is Reply {
  return isRecord(value) && typeof value.id === 'string' && typeof value.body === 'string' &&
    typeof value.created_at === 'string' && validActor(value.actor)
}

type SnapshotThread = Omit<Thread, 'replies'> & { replies?: Reply[] }

function validThread(value: unknown): value is SnapshotThread {
  return isRecord(value) && typeof value.thread === 'string' && typeof value.body === 'string' &&
    (value.lifecycle === 'open' || value.lifecycle === 'resolved') &&
    typeof value.original_revision === 'string' && typeof value.current_revision === 'string' &&
    typeof value.created_at === 'string' && typeof value.updated_at === 'string' &&
    (value.replies === undefined || (Array.isArray(value.replies) && value.replies.every(validReply))) &&
    validTarget(value.original_target) && validTarget(value.current_target) &&
    validActor(value.actor) && validActor(value.status_actor) &&
    (value.status_version === undefined || (Number.isSafeInteger(value.status_version) &&
      typeof value.status_version === 'number' && value.status_version >= 0))
}

const previewOrigin = document.querySelector('meta[name="scena-preview-origin"]')?.getAttribute('content') ?? ''

function validSnapshot(value: unknown): value is Omit<Snapshot, 'threads'> & { threads: SnapshotThread[] } {
  const previewPrefix = previewOrigin ? previewOrigin + '/preview/' : '/preview/'
  return isRecord(value) && typeof value.review === 'string' && typeof value.revision === 'string' &&
    typeof value.preview === 'string' && value.preview.startsWith(previewPrefix) &&
    typeof value.version === 'number' && Number.isSafeInteger(value.version) &&
    (value.source_status === 'available' || value.source_status === 'invalid' || value.source_status === 'unavailable') &&
    (!authenticated || (typeof value.title === 'string' && validRole(value.role) && validCapabilities(value.capabilities))) &&
    Array.isArray(value.threads) && value.threads.every(validThread)
}

const api = '/api' + location.pathname
// The owner supplies a review-scoped capability in the launch URL fragment.
if (location.pathname.startsWith('/reviews/') && !guest && !authenticated && /^#[0-9a-f]{64}$/.test(location.hash)) {
  sessionStorage.setItem(api, location.hash.slice(1))
  history.replaceState(null, '', location.pathname + location.search)
}
const authority = authenticated ? null : sessionStorage.getItem(api)
export const hosted = authenticated || document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'hosted'
export const canWrite = guest || hosted || !!authority
export const readOnly = !canWrite && document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'tailnet'

export type ReviewWriter = (path: string, payload?: object) => Promise<Response>

type BoardReview = {
  id: string
  review: string
  shared: boolean
  headers: () => Record<string, string>
  active: boolean
  capture: boolean
}

export function writeReview(path: string, payload?: object) {
  const headers = new Headers({ 'Content-Type': 'application/json' })
  const invite = guestHeaders()
  if (guest && invite) headers.set('Authorization', invite.Authorization)
  if (!guest && authority) headers.set('Authorization', 'Bearer ' + authority)
  return fetch(api + path, {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    headers,
    body: JSON.stringify(payload ?? {}),
  })
}

export function useReview(onObserve: (data: unknown) => void, session?: Session, board?: BoardReview) {
  const reviewId = board?.review
  const snapshotApi = reviewId ? '/api/reviews/' + encodeURIComponent(reviewId) : api
  const localBoardId = !hosted ? board?.id : undefined
  const writeApi = localBoardId ? '/api/boards/' + encodeURIComponent(localBoardId) +
    '/reviews/' + encodeURIComponent(reviewId!) : snapshotApi
  const boardHeaders = board?.headers
  const sharedBoard = board?.shared
  const activeBoard = board?.active
  const capturingBoard = board?.capture
  const [review, setReview] = useState<Snapshot>()
  const [connection, setConnection] = useState('')
  const observe = useEffectEvent(onObserve)
  const [access, setAccess] = useState<'pin' | 'denied' | 'revoked' | 'signed-out'>()
  const version = useRef<number>(undefined)
  const lastRead = useRef(0)
  const appliedRead = useRef(0)
  const heldAccess = useRef(false)
  const inFlight = useRef(new AbortController())
  const clearAccess = useCallback((reason: 'denied' | 'revoked' | 'signed-out') => {
    appliedRead.current = ++lastRead.current
    inFlight.current.abort()
    inFlight.current = new AbortController()
    version.current = undefined
    setReview(undefined)
    setAccess(reason)
  }, [])

  const write = useCallback<ReviewWriter>(async (path, payload) => {
    const signal = inFlight.current.signal
    if (!session) {
      if (!boardHeaders) return writeReview(path, payload)
      return fetch(writeApi + path, {
        method: 'POST', headers: { ...boardHeaders(), 'Content-Type': 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), body: JSON.stringify(payload ?? {}),
      })
    }
    const response = await hostedWrite(writeApi + path, session, payload ?? {}, 'POST', signal)
    if (response.status === 401 && !signal.aborted) clearAccess('signed-out')
    return response
  }, [session, clearAccess, boardHeaders, writeApi])

  const refresh = useCallback(async (poll = false) => {
    const read = ++lastRead.current
    const signal = AbortSignal.any([inFlight.current.signal, AbortSignal.timeout(5000)])
    const target = guest && poll && version.current !== undefined ? snapshotApi + '?since=' + version.current : snapshotApi
    const request = () => fetch(target, { signal, headers: boardHeaders?.() ?? guestHeaders(), cache: 'no-store' })
    let response = await request()
    if (guest && response.status === 401 && discardGuestSession()) response = await request()
    if (guest && (response.status === 401 || response.status === 403 || response.status === 428)) {
      version.current = undefined
      setReview(undefined)
      setAccess(response.status === 428 ? 'pin' : 'denied')
      return
    }
    if ((session || boardHeaders) && read < appliedRead.current) return
    if ((session || boardHeaders) && (response.status === 401 || response.status === 403 || response.status === 404)) {
      clearAccess(response.status === 401 ? 'signed-out' : heldAccess.current ? 'revoked' : 'denied')
      return
    }
    if (!response.ok) throw Error()
    if (response.status === 204) {
      setConnection('')
      return
    }
    const next: unknown = await response.json()
    if (!validSnapshot(next) || (reviewId && next.review !== reviewId)) throw Error()
    const snapshot: Snapshot = { ...next, threads: next.threads.map(thread => ({ ...thread, replies: thread.replies ?? [] })) }
    if (session || boardHeaders) {
      if (read < appliedRead.current) return
      appliedRead.current = read
      heldAccess.current = true
      setAccess(undefined)
    }
    version.current = Math.max(version.current ?? 0, snapshot.version)
    setReview(previous => previous && previous.version > snapshot.version ? previous : snapshot)
    setConnection('')
    return snapshot
  }, [session, clearAccess, snapshotApi, reviewId, boardHeaders])

  useEffect(() => () => { inFlight.current.abort() }, [])

  useEffect(() => {
    if (boardHeaders) {
      let stopped = false
      let timer = 0
      async function refreshBoardReview() {
        try {
          await refresh()
        } catch {
          if (!stopped) setConnection('Review unavailable')
        }
        if (!stopped && !capturingBoard) timer = window.setTimeout(refreshBoardReview, activeBoard ? 1000 : 2000)
      }
      void refreshBoardReview()
      return () => { stopped = true; clearTimeout(timer) }
    }
    if (session && access) return
    if (guest) {
      if (access) return
      let stopped = false
      let retry: number | undefined
      async function poll() {
        let delay = 1500
        try {
          await refresh(true)
        } catch {
          if (!stopped) setConnection('Reconnecting to review')
          delay = 4000
        }
        if (!stopped) retry = window.setTimeout(poll, delay)
      }
      void poll()
      return () => { stopped = true; clearTimeout(retry) }
    }
    let stopped = false
    let retry: number | undefined
    let reconnect: number | undefined
    let syncing = false
    let requested = false
    async function sync() {
      requested = true
      if (syncing) return
      syncing = true
      clearTimeout(retry)
      try {
        while (requested && !stopped) {
          requested = false
          await refresh()
        }
      } catch {
        if (!stopped) {
          setConnection('Review unavailable')
          retry = window.setTimeout(sync, 1000)
        }
      } finally {
        syncing = false
      }
    }
    function revalidate() {
      appliedRead.current = ++lastRead.current
      void sync()
    }
    function connect() {
      const source = new EventSource(api + '/events')
      source.onopen = sync
      source.onmessage = sync
      source.addEventListener('observe', (event: MessageEvent<unknown>) => observe(event.data))
      source.onerror = () => {
        if (stopped) return
        setConnection('Reconnecting to review')
        if (!session) return
        void sync()
        if (source.readyState === EventSource.CLOSED) {
          reconnect = window.setTimeout(() => { events = connect() }, 3000)
        }
      }
      if (session) {
        source.addEventListener('access', sync)
        source.addEventListener('revoked', revalidate)
      }
      return source
    }
    let events = connect()
    if (session) document.addEventListener('visibilitychange', sync)
    void sync()
    return () => {
      stopped = true
      clearTimeout(retry)
      clearTimeout(reconnect)
      events.close()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [refresh, access, session, boardHeaders, activeBoard, capturingBoard])

  useEffect(() => {
    if (!activeBoard || capturingBoard || sharedBoard || authenticated || access) return
    // Only the active review needs observations. Other cards use polling.
    const events = new EventSource(snapshotApi + '/events')
    const onObservation = (event: MessageEvent<unknown>) => observe(event.data)
    events.addEventListener('observe', onObservation)
    return () => events.close()
  }, [activeBoard, capturingBoard, sharedBoard, access, snapshotApi])

  function reportUnavailable() {
    setConnection('Review unavailable')
  }

  return { review, connection, refresh, reportUnavailable, write, access, unlocked: () => setAccess(undefined) }
}

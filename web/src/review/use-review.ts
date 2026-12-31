import { instanceName } from '../instance'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { authenticated, hostedWrite, validCapabilities, validRole } from '../access/hosted-api'
import { authorHeaders } from '../author-key'
import type { Capabilities, Role, Session } from '../access/hosted-api'
import { isRecord, validTarget } from '../preview/preview-protocol'
import { discardGuestSession, guest, guestHeaders } from './guest-access'
import type { Target } from '../preview/preview-protocol'
import type { BoardReviewSync, PreviewPriority, ReviewRead, ReviewWatch } from './board-review-sync'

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
  deleted?: boolean
  can_delete?: boolean
  can_delete_thread?: boolean
  status_actor?: Actor
  status_version?: number
}
export type Reply = { id: string, body: string, created_at: string, actor?: Actor, deleted?: boolean, can_delete?: boolean }
export type ReviewDeletion = { kind: 'comment' } | { kind: 'reply', id: string } | { kind: 'thread', message_count: number }

export type ConnectionGrant = { id: string, origins: string[], preview?: string }

export type Snapshot = {
  review: string
  revision: string
  preview: string
  connect?: ConnectionGrant
  version: number
  submissionScope?: string
  submissionSession?: string
  transfer_read_only?: boolean
  transfer_available?: boolean
  history?: { revision: string, preview: string }[]
  latest_published_revision?: string
  source_status: 'available' | 'invalid' | 'unavailable'
  threads: Thread[]
  title?: string
  role?: Role
  capabilities?: Capabilities
  local_write?: boolean
}

function validActor(value: unknown): value is Actor | undefined {
  return value === undefined || (isRecord(value) &&
    (value.role === 'author' || value.role === 'agent' || value.role === 'reviewer') &&
    (value.name === undefined || typeof value.name === 'string'))
}

export function validReply(value: unknown): value is Reply {
  return isRecord(value) && typeof value.id === 'string' && typeof value.body === 'string' &&
    typeof value.created_at === 'string' && validActor(value.actor) &&
    (value.deleted === undefined || typeof value.deleted === 'boolean') &&
    (value.can_delete === undefined || typeof value.can_delete === 'boolean')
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
    (value.deleted === undefined || typeof value.deleted === 'boolean') &&
    (value.can_delete === undefined || typeof value.can_delete === 'boolean') &&
    (value.can_delete_thread === undefined || typeof value.can_delete_thread === 'boolean') &&
    (value.status_version === undefined || (Number.isSafeInteger(value.status_version) &&
      typeof value.status_version === 'number' && value.status_version >= 0))
}

const previewOrigin = document.querySelector('meta[name="scena-preview-origin"]')?.getAttribute('content') ?? ''

function validConnect(value: unknown, preview: string): value is ConnectionGrant | undefined {
  if (value === undefined) return true
  if (!isRecord(value) || typeof value.id !== 'string' ||
      !Array.isArray(value.origins) || !value.origins.length ||
      !value.origins.every(origin => typeof origin === 'string' && origin.startsWith('https://'))) return false
  if (authenticated) return value.preview === undefined
  if (typeof value.preview !== 'string') return false
  try {
    const offline = new URL(preview, location.origin)
    const online = new URL(value.preview, location.origin)
    return online.origin === offline.origin && online.pathname === offline.pathname &&
      !online.username && !online.password && !online.hash &&
      /^[0-9a-f]{64}$/.test(online.searchParams.get('connect') ?? '')
  } catch {
    return false
  }
}

function validSnapshot(value: unknown): value is Omit<Snapshot, 'threads'> & { threads: SnapshotThread[] } {
  const previewPrefix = previewOrigin ? previewOrigin + '/preview/' : '/preview/'
  return isRecord(value) && typeof value.review === 'string' && typeof value.revision === 'string' &&
    typeof value.preview === 'string' && value.preview.startsWith(previewPrefix) && validConnect(value.connect, value.preview) &&
    typeof value.version === 'number' && Number.isSafeInteger(value.version) &&
    (value.transfer_read_only === undefined || typeof value.transfer_read_only === 'boolean') &&
    (value.transfer_available === undefined || typeof value.transfer_available === 'boolean') &&
    (value.latest_published_revision === undefined || (typeof value.latest_published_revision === 'string' && /^[0-9a-f]{64}$/.test(value.latest_published_revision))) &&
    (value.history === undefined || (Array.isArray(value.history) && value.history.every(revision =>
      isRecord(revision) && typeof revision.revision === 'string' && /^[0-9a-f]{64}$/.test(revision.revision) &&
      typeof revision.preview === 'string' && revision.preview.startsWith(previewPrefix)))) &&
    (value.source_status === 'available' || value.source_status === 'invalid' || value.source_status === 'unavailable') &&
    (typeof value.title === 'string' || (!authenticated && value.title === undefined)) &&
    (!authenticated || (validRole(value.role) && validCapabilities(value.capabilities))) &&
    (value.local_write === undefined || typeof value.local_write === 'boolean') &&
    Array.isArray(value.threads) && value.threads.every(validThread)
}

function parseSnapshot(value: unknown, reviewId?: string): Snapshot {
  if (!validSnapshot(value) || (reviewId && value.review !== reviewId)) throw Error('Review unavailable')
  return { ...value, threads: value.threads.map(thread => ({ ...thread, replies: thread.replies ?? [] })) }
}

function sameSnapshot(left: Snapshot, right: Snapshot) {
  return left.version === right.version && left.source_status === right.source_status &&
    left.revision === right.revision && left.preview === right.preview && left.title === right.title &&
    left.transfer_read_only === right.transfer_read_only && left.transfer_available === right.transfer_available &&
    left.history?.length === right.history?.length && left.latest_published_revision === right.latest_published_revision &&
    left.local_write === right.local_write && left.role === right.role && left.capabilities?.comment === right.capabilities?.comment &&
    left.capabilities?.edit === right.capabilities?.edit &&
    left.capabilities?.manage_access === right.capabilities?.manage_access &&
    left.submissionScope === right.submissionScope && left.submissionSession === right.submissionSession
}

const api = '/api' + location.pathname
const mode = document.querySelector('meta[name="scena-access"]')?.getAttribute('content')
const secret = /^[0-9a-f]{64}$/
const submissionTokenKey = api + '/submit-token'
export const submissionPendingKey = 'scena/drafts/' + location.pathname + '/submission'
export function clearSubmissionPending() {
  try { sessionStorage.removeItem(submissionPendingKey) } catch {}
}
const standalone = /^\/reviews\/[a-f0-9-]{36}$/.test(location.pathname)
if (standalone && !guest && !authenticated) {
  const fragment = location.hash.slice(1)
  if ((mode === 'hosted' || mode === 'tailnet') && fragment.startsWith('submit=') && secret.test(fragment.slice(7))) {
    sessionStorage.setItem(submissionTokenKey, fragment.slice(7))
    sessionStorage.removeItem(api)
    history.replaceState(null, '', location.pathname + location.search)
  } else if (secret.test(fragment)) {
    sessionStorage.setItem(api, fragment)
    sessionStorage.removeItem(submissionTokenKey)
    history.replaceState(null, '', location.pathname + location.search)
  }
  // Opening another grant for this same review can be a hash-only navigation.
  // Reinitialize credentials and recover pending attempts under the new scope.
  window.addEventListener('hashchange', () => {
    const next = location.hash.slice(1)
    if (secret.test(next) || next.startsWith('submit=') && secret.test(next.slice(7))) {
      location.reload()
    }
  })
}
let authority = authenticated ? null : sessionStorage.getItem(api)
const submissionToken = standalone && !guest && !authenticated && (mode === 'hosted' || mode === 'tailnet')
  ? sessionStorage.getItem(submissionTokenKey) : null
const scopeHeader = 'scena-submissions'
const tokenHeader = 'x-scena-submission-token'
export const hosted = authenticated || mode === 'hosted'
export const localReview = !mode || mode === 'local'
export const canWrite = guest || hosted || !!authority
export const readOnly = !canWrite && document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'tailnet'
export const legacyLocalRetry = standalone && !hosted && !guest && mode !== 'tailnet' && !!authority

export type WriteProgress = (state: 'pending' | 'saved' | 'failed') => void
export type ReviewWriter = (path: string, payload?: object) => Promise<Response>
export type SubmissionWriter = (scope: string, payload: object) => Promise<Response>

type BoardReview = {
  id: string
  review: string
  readKey: string
  reads: BoardReviewSync<Snapshot>
  priority: PreviewPriority
  shared: boolean
  headers: () => Record<string, string>
  active: boolean
  capture: boolean
}

function reviewHeaders() {
  if (guest) return guestHeaders()
  if (authority) return { Authorization: 'Bearer ' + authority }
  if (hosted && !authenticated) return authorHeaders()
}

export async function transferRequest(payload: object): Promise<unknown> {
  const headers = new Headers(reviewHeaders())
  headers.set('Content-Type', 'application/json')
  const response = await fetch(api + '/transfer', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(45000),
    headers, body: JSON.stringify(payload),
  })
  if (response.status === 409) {
    const conflict: unknown = await response.json().catch(() => null)
    if (isRecord(conflict) && conflict.error === 'pending_agent_request' && typeof conflict.thread === 'string') {
      const ids = conflict.thread.split('/')
      const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
      if (ids.length === 2 && ids.every(id => uuid.test(id)) && location.pathname === '/reviews/' + ids[0]) {
        throw Error(`A local agent request is pending. After handling it, run scena threads ack ${conflict.thread} --local and retry the transfer.`)
      }
    }
  }
  if (!response.ok) throw Error(`Check the destination and source, then retry. Sign in with the ${instanceName} CLI if required.`)
  return response.json()
}

export function writeReview(path: string, payload?: object) {
  const headers = new Headers(reviewHeaders())
  headers.set('Content-Type', 'application/json')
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
  const boardSnapshotApi = localBoardId && !board?.shared
    ? snapshotApi + '?board=' + encodeURIComponent(localBoardId) : snapshotApi
  const writeApi = localBoardId ? '/api/boards/' + encodeURIComponent(localBoardId) +
    '/reviews/' + encodeURIComponent(reviewId!) : snapshotApi
  const boardHeaders = board?.headers
  const boardReads = board?.reads
  const boardReadKey = board?.readKey
  const boardPriority = board?.priority
  const watch = useRef<ReviewWatch>(undefined)
  const initialPriority = useEffectEvent(() => boardPriority ?? 'offscreen')
  const sharedBoard = board?.shared
  const boardAuthor = !!sharedBoard || (hosted && !authenticated)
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
    if (!boardHeaders) clearSubmissionPending()
    setReview(undefined)
    setAccess(reason)
  }, [boardHeaders])

  const write = useCallback<ReviewWriter>(async (path, payload) => {
    const signal = inFlight.current.signal
    if (!session) {
      if (!boardHeaders) return writeReview(path, payload)
      return fetch(writeApi + path, {
        method: 'POST', headers: { ...boardHeaders(), ...(boardAuthor ? authorHeaders() : {}), 'Content-Type': 'application/json' },
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]), body: JSON.stringify(payload ?? {}),
      })
    }
    const response = await hostedWrite(writeApi + path, session, payload ?? {}, 'POST', signal)
    if (response.status === 401 && !signal.aborted) {
      clearAccess('signed-out')
      if (boardReadKey) void boardReads?.refresh(boardReadKey, true)
    }
    return response
  }, [session, clearAccess, boardHeaders, boardAuthor, writeApi, boardReads, boardReadKey])

  const writeSubmission: SubmissionWriter = (scope, payload) => {
    const headers = new Headers({ 'Content-Type': 'application/json', [scopeHeader]: scope })
    if (session) headers.set('X-Scena-CSRF', session.csrf_token)
    else if (submissionToken) headers.set(tokenHeader, submissionToken)
    else if (authority) headers.set('Authorization', 'Bearer ' + authority)
    return fetch(snapshotApi + '/submissions', {
      method: 'POST', headers, redirect: 'error', body: JSON.stringify(payload),
      signal: AbortSignal.any([inFlight.current.signal, AbortSignal.timeout(5000)]),
    })
  }

  const refresh = useCallback(async (poll = false) => {
    if (boardReads && boardReadKey) return boardReads.refresh(boardReadKey, true)
    const read = ++lastRead.current
    const signal = AbortSignal.any([inFlight.current.signal, AbortSignal.timeout(5000)])
    const target = guest && poll && version.current !== undefined ? snapshotApi + '?since=' + version.current : snapshotApi
    const request = () => {
      const headers = new Headers(reviewHeaders())
      if (!boardHeaders && submissionToken) headers.set(tokenHeader, submissionToken)
      return fetch(target, { signal, headers, cache: 'no-store', redirect: 'error' })
    }
    let response = await request()
    if (guest && response.status === 401 && discardGuestSession()) response = await request()
    if (guest && (response.status === 401 || response.status === 403 || response.status === 428)) {
      version.current = undefined
      setReview(undefined)
      setAccess(response.status === 428 ? 'pin' : 'denied')
      return
    }
    if (read < appliedRead.current) return
    if (response.status === 404 || ((session || boardHeaders) && (response.status === 401 || response.status === 403))) {
      clearAccess(response.status === 401 ? 'signed-out' : heldAccess.current ? 'revoked' : 'denied')
      if (!session && !boardHeaders) setConnection('Review unavailable')
      return
    }
    if (!response.ok) throw Error()
    if (response.status === 204) {
      setConnection('')
      return
    }
    const snapshot = parseSnapshot(await response.json(), reviewId)
    if (read < appliedRead.current) return
    if (standalone && authority && snapshot.local_write === false) {
      authority = null
      sessionStorage.removeItem(api)
    }
    appliedRead.current = read
    const scope = response.headers.get(scopeHeader)
    snapshot.submissionScope = !boardHeaders && !guest && standalone && (session || submissionToken || authority) &&
      location.pathname === '/reviews/' + snapshot.review && scope && secret.test(scope) ? scope : undefined
    snapshot.submissionSession = snapshot.submissionScope ? session?.csrf_token : undefined
    if (!boardHeaders && !guest && standalone && !snapshot.submissionScope) clearSubmissionPending()
    if (session || boardHeaders) {
      heldAccess.current = true
      setAccess(undefined)
    }
    version.current = Math.max(version.current ?? 0, snapshot.version)
    setReview(previous => previous && previous.version > snapshot.version ? previous : snapshot)
    setConnection('')
    return snapshot
  }, [session, clearAccess, snapshotApi, reviewId, boardHeaders, boardReads, boardReadKey])

  useEffect(() => () => { inFlight.current.abort() }, [])

  useEffect(() => {
    if (!boardReads || !boardReadKey || !boardHeaders) return
    // Authenticated editing requests a separate single-use preview ticket for each iframe.
    // CLI capture still uses the snapshot ticket with its injected read credential.
    const target = session ? snapshotApi + '?defer_preview=true' : boardSnapshotApi
    async function load(signal: AbortSignal): Promise<ReviewRead<Snapshot>> {
      const response = await fetch(target, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        headers: { ...boardHeaders?.(), ...(boardAuthor ? authorHeaders() : {}) }, cache: 'no-store',
      })
      if (response.status === 401) return { status: 'signed-out' }
      if (response.status === 403 || response.status === 404) return { status: 'denied' }
      if (!response.ok) throw Error('Review unavailable')
      return { status: 'ready', snapshot: parseSnapshot(await response.json(), reviewId) }
    }
    const subscription = boardReads.watch(boardReadKey, load, result => {
      if (result.status === 'ready') {
        const { snapshot } = result
        heldAccess.current = true
        setAccess(undefined)
        setConnection('')
        setReview(previous => previous &&
          (previous.version > snapshot.version || sameSnapshot(previous, snapshot)) ? previous : snapshot)
      } else if (result.status === 'unavailable') {
        setConnection('Review unavailable')
      } else {
        clearAccess(result.status === 'signed-out' ? 'signed-out' : heldAccess.current ? 'revoked' : 'denied')
      }
    }, initialPriority())
    watch.current = subscription
    return () => {
      subscription.stop()
      watch.current = undefined
    }
  }, [boardAuthor, boardHeaders, boardReads, boardReadKey, boardSnapshotApi, clearAccess, reviewId, session, snapshotApi])

  useEffect(() => {
    if (boardPriority) watch.current?.prioritize(boardPriority)
  }, [boardPriority])

  useEffect(() => {
    if (boardHeaders) return
    if (access) return
    if (guest) {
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
      if (session) source.addEventListener('access', sync)
      source.addEventListener('revoked', () => {
        if (session) revalidate()
        else {
          clearAccess('revoked')
          setConnection('Review unavailable')
          source.close()
        }
      })
      return source
    }
    let events = connect()
    if (session || submissionToken) document.addEventListener('visibilitychange', sync)
    const submissionPoll = (submissionToken || session) && standalone ? window.setInterval(() => {
      if (document.visibilityState === 'visible') void sync()
    }, 5000) : undefined
    void sync()
    return () => {
      stopped = true
      clearTimeout(retry)
      clearTimeout(reconnect)
      clearInterval(submissionPoll)
      events.close()
      document.removeEventListener('visibilitychange', sync)
    }
  }, [refresh, access, session, boardHeaders, clearAccess])

  useEffect(() => {
    if (!activeBoard || capturingBoard || sharedBoard || access) return
    // Only the active review needs observations.
    const events = new EventSource(snapshotApi + '/events')
    const revalidate = () => {
      if (boardReadKey) void boardReads?.refresh(boardReadKey, true)
    }
    events.onmessage = () => {
      if (boardReadKey) void boardReads?.refresh(boardReadKey)
    }
    events.addEventListener('access', revalidate)
    events.addEventListener('revoked', revalidate)
    events.addEventListener('observe', (event: MessageEvent<unknown>) => observe(event.data))
    return () => events.close()
  }, [activeBoard, capturingBoard, sharedBoard, access, snapshotApi, boardReads, boardReadKey])

  function reportUnavailable() {
    setConnection('Review unavailable')
  }

  return { review, connection, refresh, reportUnavailable, write, writeSubmission, access, unlocked: () => setAccess(undefined) }
}

import { boardKey, credential } from './local-access'
import { isRecord } from './preview/preview-protocol'

type Change = 'review_seen' | 'canvas_seen' | { name: string }
type Preferences = { name: string | null, review_seen: boolean, canvas_seen: boolean }

let saved: Preferences | undefined
let request: ((action: 'read' | Change) => Promise<Response>) | undefined
let nameWrites = Promise.resolve()
let nameVersion = 0
const nameFailure = 'Could not save your display name. It may be lost when you leave.'
let notice = ''
const listeners = new Set<() => void>()

export function preferenceNotice() { return notice }
export function subscribePreferenceNotice(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function dismissPreferenceNotice() { setNotice('') }

function setNotice(message: string) {
  notice = message
  for (const listener of listeners) listener()
}

async function readPreferences(response: Response): Promise<Preferences | undefined> {
  if (!response.ok) return
  const data: unknown = await response.json()
  if (!isRecord(data) || !(data.name === null || typeof data.name === 'string' &&
    Array.from(data.name).length <= 80 && !/\p{Cc}/u.test(data.name)) ||
    typeof data.review_seen !== 'boolean' || typeof data.canvas_seen !== 'boolean') return
  return { name: data.name, review_seen: data.review_seen, canvas_seen: data.canvas_seen }
}

export async function preparePreferences() {
  const mode = document.querySelector('meta[name="scena-access"]')?.getAttribute('content')
  if (mode !== 'local' && mode !== 'tailnet') return
  const { pathname, search, hash } = location
  const resource = pathname.match(/^\/(boards|reviews)\/([a-f0-9-]{36})$/)
  if (!resource || new URLSearchParams(search).has('capture')) return
  const storage = resource[1] === 'boards' ? boardKey(resource[2]!) : '/api' + pathname
  const token = hash ? hash.slice(1) : sessionStorage.getItem(storage)
  if (!token || !credential.test(token)) return

  const path = '/api/preferences/' + (mode === 'local' ? 'local' : 'peer') + pathname
  request = action => fetch(path, {
    method: 'POST', redirect: 'error', keepalive: action !== 'read',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(action), signal: AbortSignal.timeout(2000),
  })
  // A failed read must not send local names to origin-wide browser storage.
  saved = { name: null, review_seen: false, canvas_seen: false }
  const response = await request('read')
  if (mode === 'tailnet' && response.status === 403) {
    // Read-only peer links retain their existing browser preferences.
    saved = undefined
    request = undefined
    return
  }
  saved = await readPreferences(response) ?? saved
}

async function save(change: Change): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await request?.(change)
      if (response?.ok) return true
    } catch { /* Retry once, including an interrupted response. */ }
  }
  return false
}

export function profileName() {
  return saved?.name
}

export function rememberName(name: string) {
  if (!saved) return
  saved.name = name
  const version = ++nameVersion
  const write = nameWrites.then(async () => {
    const ok = await save({ name })
    if (version === nameVersion) {
      if (!ok) setNotice(nameFailure)
      else if (notice === nameFailure) setNotice('')
    }
    return ok
  })
  nameWrites = write.then(() => {})
  return write
}

export async function refreshProfileName() {
  if (!saved || !request) return
  const version = nameVersion
  const read = nameWrites.then(async () => {
    try {
      if (!saved || !request || version !== nameVersion) return
      const data = await readPreferences(await request('read'))
      if (data && version === nameVersion) saved.name = data.name
    } catch { /* Keep the current name if the authorized read fails. */ }
  })
  nameWrites = read
  await read
}

export function profileTour(surface: 'review' | 'canvas') {
  return saved?.[surface === 'review' ? 'review_seen' : 'canvas_seen']
}

export function rememberTour(surface: 'review' | 'canvas') {
  if (!saved || profileTour(surface)) return
  const key = surface === 'review' ? 'review_seen' : 'canvas_seen'
  saved[key] = true
  return save(key).then(ok => {
    if (!ok) setNotice('Could not save your tour preference. The tour may appear again.')
    return ok
  })
}

import { boardKey, credential } from './local-access'
import { isRecord } from './preview/preview-protocol'

type Change = 'review_seen' | 'canvas_seen' | { name: string }
type Preferences = { name: string | null, review_seen: boolean, canvas_seen: boolean }

let saved: Preferences | undefined
let save: ((change: Change) => void) | undefined

export async function preparePreferences() {
  const mode = document.querySelector('meta[name="scena-access"]')?.getAttribute('content')
  if (mode !== 'local' && mode !== 'tailnet') return
  const { pathname, search, hash } = location
  const resource = pathname.match(/^\/(boards|reviews)\/([a-f0-9-]{36})$/)
  if (!resource || new URLSearchParams(search).has('capture') || !navigator.cookieEnabled) return
  const storage = resource[1] === 'boards' ? boardKey(resource[2]!) : '/api' + pathname
  const token = hash ? hash.slice(1) : sessionStorage.getItem(storage)
  if (!token || !credential.test(token)) return

  const path = '/api/preferences/' + (mode === 'local' ? 'local' : 'peer') + pathname
  const request = (action: 'read' | Change) => fetch(path, {
    method: 'POST', redirect: 'error', keepalive: action !== 'read',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(action), signal: AbortSignal.timeout(2000),
  })
  const response = await request('read')
  if (!response.ok) return
  const data: unknown = await response.json()
  if (!isRecord(data) || !(data.name === null || typeof data.name === 'string' &&
    Array.from(data.name).length <= 80 && !/\p{Cc}/u.test(data.name)) ||
    typeof data.review_seen !== 'boolean' || typeof data.canvas_seen !== 'boolean') return
  saved = { name: data.name, review_seen: data.review_seen, canvas_seen: data.canvas_seen }
  save = change => { void request(change).catch(() => {}) }
}

export function profileName() {
  return saved?.name
}

export function rememberName(name: string) {
  if (!saved) return
  saved.name = name
  save?.({ name })
}

export function profileTour(surface: 'review' | 'canvas') {
  return saved?.[surface === 'review' ? 'review_seen' : 'canvas_seen']
}

export function rememberTour(surface: 'review' | 'canvas') {
  if (!saved || profileTour(surface)) return
  const key = surface === 'review' ? 'review_seen' : 'canvas_seen'
  saved[key] = true
  save?.(key)
}

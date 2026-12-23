import { useEffect, useRef, useState } from 'react'
import type { Session } from '../access/hosted-api'
import { credential, homeHeaders } from '../local-access'
import { applyPreferences, changePreferences, loadPreferences, validFeed } from './feed'
import type { NotificationAction, NotificationFeed } from './feed'

type Options = { enabled: boolean, session?: Session, review?: string }
const endpoint = '/api/notifications'

export function useNotifications({ enabled, session, review }: Options) {
  const [feed, setFeed] = useState<NotificationFeed>()
  const [toastIds, setToastIds] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  const mutationPending = useRef(false)
  const seen = useRef<Set<string> | null>(null)
  const raw = useRef<NotificationFeed | undefined>(undefined)
  const clockOffset = useRef(0)
  const latestAt = useRef(0)
  const prefs = useRef<ReturnType<typeof loadPreferences> | undefined>(undefined)
  const timer = useRef<number | undefined>(undefined)
  const home = homeHeaders().Authorization
  let bearer = home
  if (!session && !bearer && review) {
    try {
      const token = sessionStorage.getItem('/api/reviews/' + review)
      if (token && credential.test(token)) bearer = 'Bearer ' + token
    } catch {}
  }
  const local = document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'local'
  const eligible = enabled && (!!session || local && !!bearer)
  const scopedReview = !home && !session ? review : undefined
  const scope = session ? 'hosted' : scopedReview ? 'review' : 'home'

  function dismiss(ids?: string[]) {
    if (!ids) {
      clearTimeout(timer.current)
      setToastIds([])
    } else setToastIds(current => current.filter(id => !ids.includes(id)))
  }

  function apply(next: NotificationFeed, serverTime?: number) {
    const previous = seen.current
    const cutoff = latestAt.current
    latestAt.current = Math.max(cutoff, serverTime === undefined ? 0 : serverTime - 5000, ...next.items.map(item => Date.parse(item.at)))
    seen.current = new Set(next.items.map(item => item.id))
    setFeed(next)
    const visibleIds = new Set(next.items.filter(item => !item.read && !next.muted.includes(item.review) &&
      (next.settings.agent_replies || !item.agent)).map(item => item.id))
    const fresh = next.settings.web_toasts && previous && document.visibilityState === 'visible'
      ? next.items.filter(item => !previous.has(item.id) && Date.parse(item.at) >= cutoff && visibleIds.has(item.id)).map(item => item.id) : []
    setToastIds(current => next.settings.web_toasts ?
      [...new Set([...fresh, ...current.filter(id => visibleIds.has(id))])] : [])
    if (fresh.length) {
      clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setToastIds([]), 8500)
    }
  }

  async function send(action: NotificationAction): Promise<boolean> {
    if (!eligible || mutationPending.current) return false
    if (action.action === 'list' && active.current) return false
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const mutation = action.action !== 'list'
    if (mutation) { mutationPending.current = true; setPending(true); setError('') }
    try {
      const before = session ? prefs.current ?? loadPreferences(session.user.id) : undefined
      const at = Math.round(performance.now() + clockOffset.current)
      const preferences = before && mutation ? changePreferences(before, action, at) : before
      const payload = preferences ? { action: 'list', quiet: preferences.quiet } : action
      const response = await fetch(endpoint, {
        method: 'POST', cache: 'no-store', redirect: 'error', referrerPolicy: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(session ? { 'X-Scena-CSRF': session.csrf_token } : { Authorization: bearer! }) },
        body: JSON.stringify({ ...payload, ...(scopedReview ? { scope_review: scopedReview } : {}) }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
      })
      if (response.status === 401 || response.status === 403 || response.status === 404) {
        if (controller.signal.aborted) return false
        setFeed(undefined)
        raw.current = undefined
        seen.current = null
        dismiss()
        return false
      }
      if (!response.ok) throw Error()
      const next: unknown = await response.json()
      if (controller.signal.aborted) return false
      if (!validFeed(next) || next.scope !== scope) throw Error()
      raw.current = next
      const serverTime = next.server_ms
      clockOffset.current = serverTime - performance.now()
      if (session && preferences) {
        if (!mutation && prefs.current !== before) return false
        // Another tab may have changed a different setting while this request was pending.
        const current = mutation ? changePreferences(loadPreferences(session.user.id), action, at) : preferences
        if (mutation) localStorage.setItem('scena/notifications:' + session.user.id, JSON.stringify(current))
        prefs.current = current
        apply(applyPreferences(next, current), serverTime)
      } else apply(next, serverTime)
      setError('')
      return true
    } catch {
      if (!controller.signal.aborted) {
        // Do not display a previously authorized feed after a failed access check.
        if (!mutation) {
          setFeed(undefined)
          raw.current = undefined
          seen.current = null
          dismiss()
        } else setError('Could not update notifications. Try again.')
      }
      return false
    } finally {
      if (active.current === controller) {
        active.current = null
        mutationPending.current = false
        setPending(false)
      }
    }
  }

  // The request context changes on login, grant changes, or navigation.
  useEffect(() => {
    setFeed(undefined)
    setError('')
    setPending(false)
    mutationPending.current = false
    seen.current = null
    latestAt.current = 0
    raw.current = undefined
    prefs.current = session ? loadPreferences(session.user.id) : undefined
    dismiss()
    if (!eligible) return
    const poll = () => { if (document.visibilityState === 'visible') void send({ action: 'list' }) }
    const syncPreferences = (event: StorageEvent) => {
      if (!session || event.key !== 'scena/notifications:' + session.user.id) return
      prefs.current = loadPreferences(session.user.id)
      if (raw.current) apply(applyPreferences(raw.current, prefs.current))
      if (!mutationPending.current) {
        active.current?.abort()
        active.current = null
        poll()
      }
    }
    void send({ action: 'list' })
    const interval = window.setInterval(poll, 2000)
    document.addEventListener('visibilitychange', poll)
    window.addEventListener('storage', syncPreferences)
    return () => {
      active.current?.abort()
      active.current = null
      clearTimeout(timer.current)
      clearInterval(interval)
      document.removeEventListener('visibilitychange', poll)
      window.removeEventListener('storage', syncPreferences)
    }
  }, [eligible, session, bearer, scopedReview])

  return { feed: eligible ? feed : undefined, toastIds, pending, error, send, dismiss }
}
export type Notifications = ReturnType<typeof useNotifications>

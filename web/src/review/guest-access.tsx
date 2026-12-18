import { useEffect, useState } from 'react'
import { isRecord } from '../preview/preview-protocol'
import { AccessButton, AccessGate } from '../access/access-gate'

const credential = /^[0-9a-f]{32}\.[0-9a-f]{64}$/
const api = '/api' + location.pathname
const inviteKey = api + '/invite'
const sessionKey = api + '/session'

export const guest = document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'guest'

function readInvite() {
  const token = location.hash.slice('#invite='.length)
  return location.hash.startsWith('#invite=') && credential.test(token) ? token : null
}

if (guest) {
  const token = readInvite()
  if (token) {
    if (token !== sessionStorage.getItem(inviteKey)) sessionStorage.removeItem(sessionKey)
    sessionStorage.setItem(inviteKey, token)
  }
  if (location.hash) history.replaceState(null, '', location.pathname + location.search)
  window.addEventListener('hashchange', () => {
    if (readInvite()) location.reload()
  })
}

export function guestCredentials() {
  return guest ? sessionStorage.getItem(sessionKey) ?? sessionStorage.getItem(inviteKey) : null
}

export function guestHeaders(value = guestCredentials()) {
  return value ? { Authorization: 'Invite ' + value } : undefined
}

export function discardGuestSession() {
  if (!sessionStorage.getItem(sessionKey)) return false
  sessionStorage.removeItem(sessionKey)
  return true
}

export async function unlockGuest(pin: string) {
  const response = await fetch(api + '/unlock', {
    method: 'POST',
    headers: { ...guestHeaders(sessionStorage.getItem(inviteKey)), 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
    signal: AbortSignal.timeout(8000),
  })
  if (response.status === 429) return 'Wait a moment before trying again.'
  if (response.status === 401) return 'PIN incorrect or invite unavailable.'
  if (!response.ok) return 'Could not unlock this review.'
  const input: unknown = await response.json()
  if (!isRecord(input) || typeof input.session !== 'string' || !credential.test(input.session)) {
    return 'Could not unlock this review.'
  }
  sessionStorage.setItem(sessionKey, input.session)
}

export function GuestGate({ access, onUnlock }: { access: 'pin' | 'denied', onUnlock: () => void }) {
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (access === 'denied') return <AccessGate heading="Invite" emphasis="unavailable"
    description="Ask the review owner for an active invite link." />

  return <AccessGate heading="Unlock" emphasis="review" description="Enter the six-digit PIN from the review owner.">
    <form onSubmit={async event => {
      event.preventDefault()
      if (busy || pin.length !== 6) return
      setBusy(true)
      setError('')
      try {
        const message = await unlockGuest(pin)
        if (message) setError(message)
        else onUnlock()
      } catch {
        setError('Could not unlock this review.')
      } finally {
        setBusy(false)
      }
    }}>
      <label htmlFor="guest-pin">Six-digit PIN</label>
      <input id="guest-pin" type="text" inputMode="numeric" autoComplete="off" maxLength={6}
        className="access-gate-field" aria-invalid={Boolean(error)} aria-describedby={error ? 'guest-pin-error' : undefined}
        value={pin} onChange={event => setPin(event.target.value.replace(/[^0-9]/g, ''))} />
      {error && <p id="guest-pin-error" role="alert" className="access-gate-error">{error}</p>}
      <AccessButton type="submit" disabled={busy || pin.length !== 6}>Unlock</AccessButton>
    </form>
  </AccessGate>
}

export function useGuestPreview(path: string | undefined, generation: string) {
  const [ticket, setTicket] = useState<{ generation: string, path: string, url: string }>()
  useEffect(() => {
    if (!guest || !path) return
    const controller = new AbortController()
    const parsed = new URL(path, location.origin)
    const previewPath = parsed.pathname
    const connect = parsed.searchParams.get('connect')
    void (async () => {
      try {
        const response = await fetch(api + '/tickets' + (connect ? '?connect=' + encodeURIComponent(connect) : ''), {
          method: 'POST', headers: guestHeaders(),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
        if (!response.ok) return
        const data: unknown = await response.json()
        if (!controller.signal.aborted && isRecord(data) && typeof data.preview === 'string' &&
            data.preview.startsWith(previewPath + '?ticket=') &&
            /^[0-9a-f]{64}$/.test(new URL(data.preview, location.origin).searchParams.get('ticket') ?? '') &&
            new URL(data.preview, location.origin).searchParams.get('connect') === connect) {
          setTicket({ generation, path, url: data.preview })
        }
      } catch {
        // The preview bridge reports timeouts and offers a fresh load.
      }
    })()
    return () => controller.abort()
  }, [path, generation])
  if (!guest) return path
  return ticket && ticket.generation === generation && ticket.path === path ? ticket.url : undefined
}

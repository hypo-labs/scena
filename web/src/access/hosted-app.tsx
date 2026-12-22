import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CanvasApp } from '../canvas/route'
import { CatalogApp } from '../catalog/catalog-app'
import { ReviewApp } from '../review/review-app'
import { clearSubmissionPending } from '../review/use-review'
import { AccessButton, AccessGate, AccessLink } from './access-gate'
import { Person } from './access-person'
import { Administration } from './administration'
import { HostedError, loadSession, loginUrl, redeemInvite, requestStatus, sendRequest, signOut } from './hosted-api'
import type { Provider, RequestStatus, Session } from './hosted-api'

function SignIn({ providers, review, setupRequired }: { providers: Provider[], review: boolean, setupRequired?: boolean }) {
  if (!providers.length) return <AccessGate heading="Sign-in" emphasis="unavailable"
    description="Ask your Scena administrator to configure sign-in." />

  return <AccessGate heading={review ? 'Open a' : 'Sign in to'} emphasis={review ? 'review' : 'Scena'}
    description={review ? 'Sign in to open this private review.' : 'Sign in to open your artifacts.'}>
    {providers.map((provider, index) => <AccessLink key={provider.id} href={loginUrl(provider)}
      variant={index === 0 ? 'primary' : 'outline'}>
      Continue with {provider.label}
    </AccessLink>)}
    {setupRequired && <AccessLink href="/auth/bootstrap" variant="plain">Set up the administrator</AccessLink>}
  </AccessGate>
}

export function HostedApp({ review, board }: { review: boolean, board?: string }) {
  const [identity, setIdentity] = useState<Awaited<ReturnType<typeof loadSession>>>()
  const [loadError, setLoadError] = useState(false)
  const [signOutError, setSignOutError] = useState(false)
  const signOutInProgress = useRef(false)

  const reloadSession = useCallback(async (signal?: AbortSignal) => {
    try {
      const fresh = await loadSession(signal)
      if (signal?.aborted) return
      if (!fresh.session) clearSubmissionPending()
      setIdentity(fresh)
      setLoadError(false)
    } catch {
      if (!signal?.aborted) setLoadError(true)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void reloadSession(controller.signal)
    return () => controller.abort()
  }, [reloadSession])

  function sessionEnded() {
    clearSubmissionPending()
    setIdentity(previous => previous && { ...previous, session: null })
    void reloadSession()
  }

  async function logout() {
    if (!identity?.session || signOutInProgress.current) return
    signOutInProgress.current = true
    setSignOutError(false)
    try {
      await signOut(identity.session)
      clearSubmissionPending()
      setIdentity({ providers: identity.providers, session: null })
    } catch (error) {
      if (error instanceof HostedError && error.status === 401) sessionEnded()
      else setSignOutError(true)
    } finally {
      signOutInProgress.current = false
    }
  }

  if (loadError) return <AccessGate heading="Sign-in" emphasis="unavailable"
    description="Scena could not check your session.">
    <AccessButton onClick={() => void reloadSession()}>Try again</AccessButton>
  </AccessGate>
  if (!identity) return <AccessGate heading="Checking" emphasis="sign-in" />
  if (!identity.session) return <SignIn providers={identity.providers} review={review} setupRequired={identity.setupRequired} />

  const { session } = identity
  const account = {
    session, onSignOut: () => void logout(), signOutError,
    onSessionEnded: sessionEnded,
  }
  if (location.pathname === "/administration") return <Administration account={account} />
  if (board) return <HostedResource key={session.user.id} account={account} board={board} />
  if (!review) return <CatalogApp key={session.user.id} account={account} />
  return <HostedResource key={session.user.id} account={account} />
}

export type HostedAccount = {
  session: Session
  onSignOut: () => void
  onSessionEnded: () => void
  signOutError: boolean
}

function HostedResource({ account, board }: { account: HostedAccount, board?: string }) {
  const [invite, setInvite] = useState(() => new URLSearchParams(location.search).get('invite'))
  const [inviteStatus, setInviteStatus] = useState<'working' | 'pending' | 'unavailable'>(
    invite ? 'working' : 'unavailable',
  )
  const { session, onSessionEnded } = account
  const expire = useRef(onSessionEnded)
  useLayoutEffect(() => { expire.current = onSessionEnded }, [onSessionEnded])
  useEffect(() => {
    if (!invite) return
    const controller = new AbortController()
    void (async () => {
      try {
        const status = await redeemInvite(session, invite, controller.signal, board ? `/api/boards/${encodeURIComponent(board)}/access` : undefined)
        if (controller.signal.aborted) return
        const url = new URL(location.href)
        url.searchParams.delete('invite')
        history.replaceState(null, '', url)
        setInviteStatus(status === 'pending' ? 'pending' : 'unavailable')
        setInvite(null)
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof HostedError && error.status === 401) {
          expire.current()
          return
        }
        setInviteStatus('unavailable')
      }
    })()
    return () => controller.abort()
  }, [invite, session, board])

  if (invite && inviteStatus === 'working') return <AccessGate heading="Checking" emphasis="invitation" />
  if (board) return <CanvasApp id={board} session={session} onSessionEnded={onSessionEnded}
    renderAccess={(id, onRetry) => <ReviewAccess key={id} resourcePath={`/boards/${encodeURIComponent(id)}`}
      account={account} denied revoked={false} unavailable={false} onRetry={onRetry}
      invitePending={id === board && inviteStatus === 'pending'} inviteUnavailable={id === board && Boolean(invite)} />} />
  return <ReviewApp account={account} renderStatus={(props) =>
    <ReviewAccess {...props} account={account}
      invitePending={inviteStatus === 'pending'} inviteUnavailable={Boolean(invite)} />} />
}

export type ReviewAccessProps = {
  denied: boolean
  revoked: boolean
  unavailable: boolean
  onRetry: () => Promise<unknown>
}

function ReviewAccess({ denied, revoked, unavailable, onRetry, account, invitePending, inviteUnavailable, resourcePath = location.pathname }:
  ReviewAccessProps & { account: HostedAccount, invitePending: boolean, inviteUnavailable: boolean, resourcePath?: string }) {
  const resource = resourcePath.startsWith('/boards/') ? 'canvas' : 'review'
  const resourceAccess = '/api' + resourcePath + '/access'
  const [status, setStatus] = useState<RequestStatus>(invitePending ? 'pending' : 'none')
  const [asking, setAsking] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const retry = useRef(onRetry)
  const expire = useRef(account.onSessionEnded)
  useLayoutEffect(() => {
    retry.current = onRetry
    expire.current = account.onSessionEnded
  }, [onRetry, account.onSessionEnded])

  useEffect(() => {
    if (!denied) return
    const controller = new AbortController()
    let timer: number | undefined
    async function check() {
      let delay = 1800
      try {
        const next = await requestStatus(controller.signal, resourceAccess)
        if (controller.signal.aborted) return
        setStatus(next)
        if (next === 'approved') await retry.current()
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof HostedError && error.status === 401) {
          expire.current()
          return
        }
        delay = 4500
      }
      if (!controller.signal.aborted) timer = window.setTimeout(check, delay)
    }
    void check()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [denied, resourceAccess])

  if (!denied) return unavailable ? <AccessGate heading={resource === 'canvas' ? 'Canvas' : 'Review'} emphasis="unavailable"
    description={`Scena could not open this ${resource}.`}>
    <AccessButton onClick={() => void onRetry().catch(() => {})}>Try again</AccessButton>
  </AccessGate> : <AccessGate heading="Opening" emphasis={resource} />

  const removed = status === 'revoked' || revoked
  const pending = status === 'pending'
  const declined = status === 'declined'
  const requesting = asking && !pending && !declined
  const gate = requesting
    ? { heading: 'Request', emphasis: 'access', description: `The ${resource} owner will see your name, email, and message.` }
    : pending
      ? { heading: 'Request', emphasis: 'sent', description: `If the owner approves your request, the ${resource} will open here. You can also return to this link later.` }
      : declined
        ? { heading: 'Request', emphasis: 'declined', description: `The ${resource} owner declined this request.` }
        : removed
          ? { heading: 'Access', emphasis: 'removed', description: `The ${resource} owner removed your access. You can send a new request.` }
          : {
            heading: 'You need',
            emphasis: 'access',
            description: inviteUnavailable
              ? `This invitation is unavailable. You can ask the ${resource} owner for access.`
              : `Only people approved by the ${resource} owner can open this link.`,
          }

  async function submit() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const status = await sendRequest(account.session, message.trim(), resourceAccess)
      setStatus(status)
      if (status === 'approved') await onRetry()
      setAsking(false)
      setMessage('')
    } catch (error) {
      if (error instanceof HostedError && error.status === 401) account.onSessionEnded()
      else setError('Could not send your request. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return <AccessGate {...gate}>
    {requesting ? <>
      <form onSubmit={event => { event.preventDefault(); void submit() }}>
        <label htmlFor="request-note">Message <span>(optional)</span></label>
        <textarea id="request-note" className="access-gate-field" rows={3} value={message} maxLength={500}
          onChange={event => setMessage(event.target.value)} placeholder="I’d like to review the next release." />
        {error && <p role="alert" className="access-gate-error">{error}</p>}
        <AccessButton disabled={busy} type="submit">{busy ? 'Sending…' : 'Send request'}</AccessButton>
      </form>
      <AccessButton variant="plain" disabled={busy} onClick={() => { setAsking(false); setError('') }}>Cancel</AccessButton>
    </> : <>
      <div className="access-current">
        <span>{pending ? 'Requested by' : 'Signed in as'}</span>
        <Person person={account.session.user} />
      </div>
      {!pending && !declined && <AccessButton onClick={() => setAsking(true)}>Request access</AccessButton>}
      <AccessButton variant="plain" onClick={account.onSignOut}>Sign out</AccessButton>
      {account.signOutError && <p role="alert" className="access-gate-error">Could not sign out. Try again.</p>}
    </>}
  </AccessGate>
}

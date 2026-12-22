import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Copy, UserPlus } from 'lucide-react'
import { CatalogHeader } from '../ui/review-theme'
import { ReviewButton } from '../ui/review-controls'
import { Person } from './access-person'
import { hostedWrite, HostedError } from './hosted-api'
import type { Person as Identity, Provider } from './hosted-api'
import type { HostedAccount } from './hosted-app'
import './administration.css'

type Member = Identity & { admin: boolean, disabled: boolean, issuer: string, admission_source: string }
type Invitation = { id: string, email: string, provider: string, expires_at: number, used_at: number | null, revoked_at: number | null }
type Policy = { mode: 'invite' | 'domain' | 'open', domain: string | null }
type Overview = { people: Member[], invitations: Invitation[], providers: Provider[], policy: Policy, google_workspace: boolean }

export function Administration({ account }: { account: HostedAccount }) {
  const { session } = account
  const [tab, setTab] = useState<'people' | 'access'>('people')
  const [data, setData] = useState<Overview>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [inviting, setInviting] = useState(false)
  const [email, setEmail] = useState('')
  const [provider, setProvider] = useState('')
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)
  const [mode, setMode] = useState<Policy['mode']>('invite')
  const [domain, setDomain] = useState('')
  const [confirmPolicy, setConfirmPolicy] = useState(false)

  const load = useCallback(async () => {
    const response = await fetch('/api/administration', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    if (!response.ok) throw new HostedError(response.status)
    const overview: Overview = await response.json()
    setData(overview)
    setMode(overview.policy.mode)
    setDomain(overview.policy.domain || '')
    setProvider(previous => previous || overview.providers[0]?.id || '')
  }, [])

  function showError(reason: unknown) {
    if (reason instanceof HostedError && reason.status === 401) account.onSessionEnded()
    else if (reason instanceof HostedError && reason.status === 403) setError('Administrator access is required.')
    else if (reason instanceof HostedError && reason.status === 409) {
      setConfirmPolicy(false)
      setError('The members affected by this change have changed. Review the current list and try again.')
      void load().catch(() => {})
    }
    else if (reason instanceof HostedError && reason.status === 422) setError('At least one active administrator is required.')
    else setError('Could not complete the request. Check your input and try again.')
  }

  useEffect(() => {
    void load().catch(showError)
  }, [load])

  async function perform(path: string, payload?: object, receiveLink = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const response = await hostedWrite('/api/administration' + path, session, payload)
      if (!response.ok) throw new HostedError(response.status)
      if (receiveLink) {
        const result = await response.json()
        setLink(result.url)
        setCopied(false)
        setEmail('')
      }
      await load()
      setConfirmPolicy(false)
    } catch (reason) {
      showError(reason)
    } finally {
      setBusy(false)
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      setError('Could not copy the link. Select the link to copy it.')
    }
  }

  const affected = data?.policy.mode === 'domain' &&
    (mode !== 'domain' || domain.trim().toLowerCase() !== data.policy.domain)
    ? data.people.filter(person => !person.disabled && person.admission_source === 'domain') : []
  const changed = !!data && (data.policy.mode !== mode || (mode === 'domain' && domain.trim().toLowerCase() !== data.policy.domain))
  const activeAdmins = data?.people.filter(person => person.admin && !person.disabled).length || 0

  return <div className="catalog administration">
    <CatalogHeader account={account} />
    <main className="administration-main">
      <a className="administration-back" href="/"><ArrowLeft size={16} aria-hidden /> All artifacts</a>
      <h1>Administration</h1>
      <p className="administration-muted">Manage who can sign in to Scena.</p>
      <nav className="administration-tabs" aria-label="Administration">
        <button aria-pressed={tab === 'people'} onClick={() => setTab('people')}>People</button>
        <button aria-pressed={tab === 'access'} onClick={() => setTab('access')}>Sign-in &amp; access</button>
      </nav>
      {error && <p role="alert" className="access-gate-error">{error}</p>}
      {!data && !error && <p role="status">Loading…</p>}
      {data && tab === 'people' && <>
        <div className="administration-section-head">
          <div><h2>People</h2><p>{data.people.filter(person => !person.disabled).length} active accounts</p></div>
          <ReviewButton primary onClick={() => { setInviting(true); setLink('') }}><UserPlus size={16} aria-hidden /> Invite someone</ReviewButton>
        </div>
        {inviting && <section className="administration-card">
          <h3>Invite someone</h3>
          <p className="administration-muted">Create a one-time link valid for seven days. Share it with the person you invite.</p>
          {link ? <>
            <label htmlFor="admission-link">Invitation link</label>
            <div className="administration-input-row">
              <input id="admission-link" className="review-field" readOnly value={link} onFocus={event => event.target.select()} />
              <ReviewButton primary onClick={() => void copy()}><Copy size={16} aria-hidden /> {copied ? 'Copied' : 'Copy link'}</ReviewButton>
            </div>
            <ReviewButton onClick={() => { setLink(''); setInviting(false) }}>Done</ReviewButton>
          </> : <form onSubmit={event => { event.preventDefault(); void perform('/invitations', { email, provider }, true) }}>
            <label htmlFor="admission-email">Email address</label>
            <input id="admission-email" className="review-field" type="email" required value={email} onChange={event => setEmail(event.target.value)} placeholder="name@example.com" />
            <label htmlFor="admission-provider">Sign-in provider</label>
            <select id="admission-provider" className="review-field" required value={provider} onChange={event => setProvider(event.target.value)}>
              {data.providers.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
            <div className="administration-actions">
              <ReviewButton onClick={() => setInviting(false)}>Cancel</ReviewButton>
              <ReviewButton primary type="submit" disabled={busy || !provider}>Create invitation</ReviewButton>
            </div>
          </form>}
        </section>}
        <ul className="administration-list">
          {data.people.map(person => <li key={person.id}>
            <Person person={person} />
            <span className="administration-status">{person.disabled ? 'Disabled' : person.admin ? 'Administrator' : person.admission_source === 'domain' ? 'Workspace member' : 'Member'}</span>
            <div className="administration-actions">
              <ReviewButton disabled={busy || person.disabled || person.admin && activeAdmins === 1}
                onClick={() => void perform('/people/' + person.id, { admin: !person.admin, disabled: false })}>
                {person.admin ? 'Remove admin' : 'Make admin'}
              </ReviewButton>
              <ReviewButton disabled={busy || !person.disabled && person.admin && activeAdmins === 1}
                onClick={() => void perform('/people/' + person.id, { admin: person.admin, disabled: !person.disabled })}>
                {person.disabled ? 'Restore access' : 'Disable'}
              </ReviewButton>
            </div>
          </li>)}
        </ul>
        <h2>Invitations</h2>
        {!data.invitations.length && <p className="administration-muted">No invitations yet.</p>}
        <ul className="administration-list">
          {data.invitations.map(invite => {
            const expired = invite.expires_at * 1000 <= Date.now()
            const status = invite.used_at ? 'Accepted' : invite.revoked_at ? 'Revoked' : expired ? 'Expired' : 'Pending'
            return <li key={invite.id}>
              <div><strong>{invite.email}</strong><p className="administration-muted">{data.providers.find(p => p.id === invite.provider)?.label || invite.provider} · Expires {new Date(invite.expires_at * 1000).toLocaleDateString()}</p></div>
              <span className="administration-status">{status}</span>
              {status === 'Pending' && <ReviewButton disabled={busy} onClick={() => void perform('/invitations/' + invite.id)}>Revoke</ReviewButton>}
            </li>
          })}
        </ul>
      </>}
      {data && tab === 'access' && <>
        <h2>Who can sign in?</h2>
        <form className="administration-card" onSubmit={event => {
          event.preventDefault()
          if (affected.length && !confirmPolicy) { setConfirmPolicy(true); return }
          void perform('/policy', { mode, domain: mode === 'domain' ? domain : null, affected: affected.map(person => person.id) })
        }}>
          <label className="administration-option">
            <input type="radio" name="admission-mode" checked={mode === 'invite'} onChange={() => { setMode('invite'); setConfirmPolicy(false) }} />
            <span><strong>Invitation only</strong><small>New people need an invitation from an administrator.</small></span>
          </label>
          <label className="administration-option">
            <input type="radio" name="admission-mode" checked={mode === 'domain'} disabled={!data.google_workspace && data.policy.mode !== 'domain'} onChange={() => { setMode('domain'); setConfirmPolicy(false) }} />
            <span><strong>Allow managed accounts</strong><small>Google Workspace accounts from the exact domain can sign in. Invitations still work.</small></span>
          </label>
          {mode === 'domain' && <div className="administration-domain">
            <label htmlFor="workspace-domain">Google Workspace domain</label>
            <input id="workspace-domain" required className="review-field" value={domain} onChange={event => { setDomain(event.target.value); setConfirmPolicy(false) }} placeholder="example.org" />
          </div>}
          <label className="administration-option">
            <input type="radio" name="admission-mode" checked={mode === 'open'} onChange={() => { setMode('open'); setConfirmPolicy(false) }} />
            <span><strong>Open sign-in</strong><small>Anyone who can sign in with a configured provider can create an account.</small></span>
          </label>
          {affected.length > 0 && <div className="administration-impact">
            <strong>{affected.length} {affected.length === 1 ? 'person will' : 'people will'} lose access.</strong>
            <ul>{affected.map(person => <li key={person.id}>{person.name} ({person.email || person.id})</li>)}</ul>
            <p>Their sessions and credentials will be revoked. Their review history will remain.</p>
          </div>}
          <div className="administration-actions">
            {confirmPolicy && <ReviewButton onClick={() => setConfirmPolicy(false)}>Cancel</ReviewButton>}
            <ReviewButton primary type="submit" disabled={busy || !changed}>{confirmPolicy ? 'Confirm access change' : 'Save changes'}</ReviewButton>
          </div>
        </form>
        <p className="administration-muted">Signing in grants access to Scena. Private reviews and organizations have their own access permissions.</p>
      </>}
    </main>
  </div>
}

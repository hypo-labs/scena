import { useEffect, useRef, useState } from 'react'
import { Server, UserPlus } from 'lucide-react'
import { CatalogHeader } from '../ui/review-theme'
import { ReviewButton } from '../ui/review-controls'
import { hostedWrite, HostedError, invitationUrl, loadAdministration } from './hosted-api'
import type { AdmissionOverview, AdmissionPolicy } from './hosted-api'
import type { HostedAccount } from './hosted-app'
import { Directory, invitationStatus, providerName } from './administration-directory'
import { PolicyForm, PolicyReview, policyChanged } from './administration-policy'
import { CreateInvitation, InvitationDetails, InvitationReady, PersonDetails } from './administration-details'
import { Drawer, DrawerTitle, Actions, Note, type Change } from './administration-controls'
import './administration.css'

const tabs = { people: 'People', invitations: 'Invitations', policy: 'Sign-in & access' }
type Tab = keyof typeof tabs
type Panel =
  | { kind: 'invite' | 'review' }
  | { kind: 'person' | 'invitation', id: string }
  | { kind: 'ready', link: string, email: string, provider: string }
  | { kind: 'discard', destination: Tab | 'home' }

function warnOnLeave(event: BeforeUnloadEvent) {
  event.preventDefault()
}

export function Administration({ account }: { account: HostedAccount }) {
  const { session } = account
  const [tab, setTab] = useState<Tab>('people')
  const [data, setData] = useState<AdmissionOverview>()
  const [draft, setDraft] = useState<AdmissionPolicy>()
  const [panel, setPanel] = useState<Panel>()
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [directoryVersion, setDirectoryVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const dirty = data && draft && policyChanged(data.policy, draft)

  function handleAccessError(reason: unknown) {
    if (!(reason instanceof HostedError) || ![401, 403].includes(reason.status)) return false
    setPanel(undefined)
    setData(undefined)
    setDraft(undefined)
    if (reason.status === 401) account.onSessionEnded()
    else setError('Administrator access is required.')
    return true
  }

  async function refresh(message = '') {
    try {
      const current = await loadAdministration()
      setData(current)
      setError(message)
      return current
    } catch (reason) {
      if (!handleAccessError(reason)) {
        setData(undefined)
        setError('Could not load the current settings. Reload the page to try again.')
      }
    }
  }

  useEffect(() => {
    if (session.user.instance_admin) void refresh()
    else setError('Administrator access is required.')
  }, [session.user.id, session.user.instance_admin])

  useEffect(() => {
    document.title = tabs[tab] + ' · Administration · Scena'
  }, [tab])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 4000)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (!dirty) return
    window.addEventListener('beforeunload', warnOnLeave)
    return () => window.removeEventListener('beforeunload', warnOnLeave)
  }, [dirty])

  function navigate(next: Tab | 'home') {
    setPanel(undefined)
    setDraft(undefined)
    setToast('')
    if (next === 'home') {
      window.removeEventListener('beforeunload', warnOnLeave)
      location.assign('/')
    } else {
      setTab(next)
    }
  }

  async function save(change: Change) {
    if (saving.current || !data) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      const response = await hostedWrite('/api/administration' + change.path, session, change.payload)
      if (!response.ok) throw new HostedError(response.status)
      if (change.path === '/invitations') {
        const link = await invitationUrl(response)
        setPanel({ kind: 'ready', link, email: change.payload.email, provider: providerName(data.providers, change.payload.provider) })
        setDirectoryVersion(value => value + 1)
        await refresh()
        return
      }
      if (change.self) {
        account.onSessionEnded()
        return
      }
      const current = await refresh()
      setPanel(undefined)
      setDraft(undefined)
      if (!current) return
      // A recipient can accept the invitation while revocation is in flight.
      if (panel?.kind === 'invitation') {
        const item = current.invitations.find(invitation => invitation.id === panel.id)
        if (!item || invitationStatus(item) !== 'Revoked') {
          setError('Invitation status changed. Review the current list.')
          return
        }
      }
      setToast(change.message)
    } catch (reason) {
      if (handleAccessError(reason)) return
      if (reason instanceof HostedError && [409, 422].includes(reason.status)) {
        await refresh(reason.status === 422 ? 'At least one active administrator is required.'
          : 'Access has changed. Review the current settings and try again.')
        setPanel(undefined)
        setDraft(undefined)
      } else if (change.path === '/invitations' && !(reason instanceof HostedError)) {
        await refresh('Could not retrieve the link. Check Invitations and revoke any unused link before trying again.')
        setPanel(undefined)
      } else {
        setError('Could not complete the request. Check your input and try again.')
      }
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  function close() {
    if (busy) return
    if (data) setError('')
    setPanel(undefined)
  }

  const pending = data?.invitations.filter(item => invitationStatus(item) === 'Pending').length
  const person = panel?.kind === 'person' && data?.people.find(item => item.id === panel.id)
  const invitation = panel?.kind === 'invitation' && data?.invitations.find(item => item.id === panel.id)
  const controls = { busy, error, close, save }
  return <div className="catalog h-dvh overflow-y-auto administration" onClickCapture={event => {
    if (dirty && !event.metaKey && !event.ctrlKey && !event.shiftKey &&
      event.target instanceof Element && event.target.closest('a[href="/"]')) {
      event.preventDefault()
      setPanel({ kind: 'discard', destination: 'home' })
    }
  }}>
    <CatalogHeader account={account}>
      <div className="catalog-context"><Server size={18} strokeWidth={1.65} aria-hidden /><span>{location.host}</span></div>
    </CatalogHeader>
    <main className="catalog-main">
      <div className="catalog-hero">
        <h1 ref={heading} tabIndex={-1}>Administration</h1>
        {data && tab !== 'policy' && <div className="catalog-hero-actions">
          <ReviewButton className="catalog-btn min-h-11 px-4 max-[360px]:px-2" primary disabled={busy} onClick={() => { setError(''); setPanel({ kind: 'invite' }) }}>
            <UserPlus size={18} strokeWidth={1.65} aria-hidden /><span>Invite<span className="admin-long"> someone</span></span>
          </ReviewButton>
        </div>}
      </div>
      {data && <div className="catalog-nav">
        <nav className="catalog-tabs" aria-label="Administration">
          {(Object.keys(tabs) as Tab[]).map(key => <ReviewButton key={key} className="catalog-tab min-h-12" aria-pressed={key === tab}
            onClick={() => {
              if (key !== tab) dirty ? setPanel({ kind: 'discard', destination: key }) : navigate(key)
            }}>
            {tabs[key]}
            {key === 'people' && <small>{data.people.length}</small>}
            {key === 'invitations' && !!pending && <small aria-label={pending + ' pending'}>{pending}</small>}
          </ReviewButton>)}
        </nav>
      </div>}
      <div className="admin-content">
        {!panel && error && <Note warning>{error}</Note>}
        {!data && !error && <p role="status">Loading…</p>}
        {data && tab !== 'policy' && <Directory key={tab + directoryVersion} tab={tab} data={data} userId={session.user.id} pending={pending}
          open={id => {
            if (busy) return
            setError('')
            setPanel({ kind: tab === 'people' ? 'person' : 'invitation', id })
          }} />}
        {data && tab === 'policy' && <PolicyForm data={data} draft={draft ?? data.policy} update={setDraft}
          busy={busy} review={() => { setError(''); setPanel({ kind: 'review' }) }} />}
      </div>
      <div role="status" className="admin-toast">{toast}</div>
    </main>
    {panel && <Drawer busy={busy} protectLink={panel.kind === 'ready'} close={close} fallback={heading}>
      {panel.kind === 'invite' && data && <CreateInvitation providers={data.providers} {...controls} />}
      {panel.kind === 'ready' && <InvitationReady {...panel} {...controls} />}
      {person && data && <PersonDetails person={person} data={data} self={person.id === session.user.id} {...controls} />}
      {invitation && data && <InvitationDetails invitation={invitation} providers={data.providers} {...controls} />}
      {panel.kind === 'review' && draft && data && <PolicyReview data={data} draft={draft} {...controls} />}
      {panel.kind === 'discard' && <>
        <DrawerTitle>Discard changes?</DrawerTitle>
        <p>Your sign-in policy has unsaved changes.</p>
        <Actions label="Discard changes" critical cancel={close} confirm={() => navigate(panel.destination)} />
      </>}
    </Drawer>}
  </div>
}

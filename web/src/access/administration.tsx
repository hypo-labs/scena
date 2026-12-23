import { Opening } from '../ui/opening'
import { useEffect, useRef, useState } from 'react'
import { Building2, KeyRound, Mail, Server, UserPlus, UsersRound } from 'lucide-react'
import { CatalogHeader } from '../ui/review-theme'
import { ReviewButton } from '../ui/review-controls'
import { hostedWrite, HostedError, invitationUrl, loadAdministration, loadOrganizations } from './hosted-api'
import type { AdmissionPolicy } from './hosted-api'
import type { HostedAccount } from './hosted-app'
import { Directory, invitationStatus, providerName } from './administration-directory'
import { PolicyForm, PolicyReview, policyChanged } from './administration-policy'
import { CreateInvitation, InvitationDetails, InvitationReady, PersonDetails } from './administration-details'
import { Drawer, DrawerTitle, Actions, Note, type Change } from './administration-controls'
import { labelOrganizations, managesOrganization, type AdministrationData, type LabeledOrganization } from './organizations'
import { OrganizationDirectory, OrganizationPanel, type OrganizationAction } from './administration-organizations'
import { isRecord } from '../preview/preview-protocol'
import './administration.css'

const tabs = { people: 'People', invitations: 'Invitations', organizations: 'Organizations', policy: 'Sign-in & access' }
type Tab = keyof typeof tabs
const icons = { people: UsersRound, invitations: Mail, organizations: Building2, policy: KeyRound }
type Overview = AdministrationData | { organizations: LabeledOrganization[] }
type Panel =
  | { kind: 'organization', action: OrganizationAction }
  | { kind: 'invite', initial?: string }
  | { kind: 'review' }
  | { kind: 'person' | 'invitation', id: string }
  | { kind: 'ready', link: string, email: string, provider: string, scope: string }
  | { kind: 'discard', destination: Tab | 'home' }

function warnOnLeave(event: BeforeUnloadEvent) {
  event.preventDefault()
}

export function Administration({ account }: { account: HostedAccount }) {
  const { session } = account
  const [tab, setTab] = useState<Tab>(session.user.instance_admin ? 'people' : 'organizations')
  const [overview, setOverview] = useState<Overview>()
  const [organizationId, setOrganizationId] = useState<string>()
  const data = overview && 'people' in overview ? overview : undefined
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
    setOverview(undefined)
    setDraft(undefined)
    if (reason.status === 401) account.onSessionEnded()
    else setError('Administrator access is required.')
    return true
  }

  async function refresh(message = '', signal?: AbortSignal): Promise<Overview | undefined> {
    try {
      const directory = session.user.instance_admin ? await loadAdministration(signal) : undefined
      const current: Overview = directory ? { ...directory, organizations: labelOrganizations(directory.organizations) }
        : { organizations: labelOrganizations(await loadOrganizations(signal)).filter(managesOrganization) }
      if (signal?.aborted) return
      if (!session.user.instance_admin && !current.organizations.length) throw new HostedError(403)
      setOverview(current)
      setError(message)
      return current
    } catch (reason) {
      if (!signal?.aborted && !handleAccessError(reason)) {
        setOverview(undefined)
        setError('Could not load the current settings. Reload the page to try again.')
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    void refresh('', controller.signal)
    return () => controller.abort()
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
    setOrganizationId(undefined)
    setError('')
    if (next === 'home') {
      window.removeEventListener('beforeunload', warnOnLeave)
      location.assign('/')
    } else {
      setTab(next)
    }
  }

  async function save(change: Change) {
    const organizationWrite = change.path.startsWith('/organizations')
    if (saving.current || !overview || (!data && !organizationWrite)) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      const response = await hostedWrite((organizationWrite ? '/api' : '/api/administration') + change.path, session, change.payload)
      if (!response.ok) throw new HostedError(response.status)
      if (change.path === '/invitations') {
        if (!data) return
        const link = await invitationUrl(response)
        const id = change.payload.organization_id
        const scope = id === null ? 'Instance only' : data.organizations.find(org => org.id === id)?.label ?? id
        setPanel({ kind: 'ready', link, scope, email: change.payload.email, provider: providerName(data.providers, change.payload.provider) })
        setDirectoryVersion(value => value + 1)
        await refresh()
        return
      }
      if (change.self) {
        account.onSessionEnded()
        return
      }
      if (change.path === '/organizations') {
        const created: unknown = await response.json()
        if (!isRecord(created) || typeof created.id !== 'string') throw Error()
        setOrganizationId(created.id)
      }
      const current = await refresh()
      setPanel(undefined)
      setDraft(undefined)
      if (!current) return
      // A recipient can accept the invitation while revocation is in flight.
      if (panel?.kind === 'invitation' && 'invitations' in current) {
        const item = current.invitations.find(invitation => invitation.id === panel.id)
        if (!item || invitationStatus(item) !== 'Revoked') {
          setError('Invitation status changed. Review the current list.')
          return
        }
      }
      setToast(change.message)
    } catch (reason) {
      if (reason instanceof HostedError && [403, 404].includes(reason.status) &&
        (organizationWrite || change.path === '/invitations')) {
        setPanel(undefined)
        await refresh('Access has changed. Review the current settings and try again.')
        return
      }
      if (handleAccessError(reason)) return
      if (reason instanceof HostedError && [409, 422].includes(reason.status)) {
        await refresh(reason.status === 422 && !organizationWrite ? 'At least one active administrator is required.'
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
    if (overview) setError('')
    setPanel(undefined)
  }

  const pending = data?.invitations.filter(item => invitationStatus(item) === 'Pending').length
  const person = panel?.kind === 'person' && data?.people.find(item => item.id === panel.id)
  const invitation = panel?.kind === 'invitation' && data?.invitations.find(item => item.id === panel.id)
  const controls = { busy, error, close, save }
  if (!overview && !error) return <Opening />
  return <div className="catalog h-dvh overflow-y-auto administration" onClickCapture={event => {
    if (dirty && !event.metaKey && !event.ctrlKey && !event.shiftKey &&
      event.target instanceof Element && event.target.closest('a[href="/"]')) {
      event.preventDefault()
      setPanel({ kind: 'discard', destination: 'home' })
    }
  }}>
    <CatalogHeader account={account} manager={!!overview}>
      <div className="catalog-context"><Server size={18} strokeWidth={1.65} aria-hidden /><span>{location.host}</span></div>
    </CatalogHeader>
    <main className="catalog-main">
      <div className="catalog-hero">
        <h1 ref={heading} tabIndex={-1}>Administration</h1>
        {data && tab !== 'policy' && !organizationId && <div className="catalog-hero-actions">
          <ReviewButton className="catalog-btn min-h-11 px-4 max-[360px]:px-2" primary disabled={busy} onClick={() => { setError(''); setPanel({ kind: 'invite' }) }}>
            <UserPlus size={18} strokeWidth={1.65} aria-hidden /><span>Invite<span className="admin-long"> someone</span></span>
          </ReviewButton>
        </div>}
      </div>
      {overview && <div className="catalog-nav">
        <nav className="catalog-tabs" aria-label="Administration">
          {(Object.keys(tabs) as Tab[]).filter(key => data || key === 'organizations').map(key => {
            const Icon = icons[key]
            return <ReviewButton key={key} className="catalog-tab min-h-12" aria-pressed={key === tab}
              aria-label={key === 'policy' ? tabs[key] : undefined}
              onClick={() => {
                if (key !== tab || organizationId) dirty ? setPanel({ kind: 'discard', destination: key }) : navigate(key)
              }}>
              <Icon size={17} aria-hidden />
              {key === 'policy' ? <span>Sign-in<span className="admin-policy-suffix"> &amp; access</span></span> : tabs[key]}
              {key === 'people' && <small>{data?.people.length}</small>}
              {key === 'organizations' && <small>{overview.organizations.length}</small>}
              {key === 'invitations' && !!pending && <small aria-label={pending + ' pending'}>{pending}</small>}
            </ReviewButton>
          })}
        </nav>
      </div>}
      <div className="admin-content">
        {!panel && error && <Note warning>{error}</Note>}
        {overview && tab === 'organizations' && <OrganizationDirectory organizations={overview.organizations}
          selected={organizationId} select={id => { setOrganizationId(id); setError('') }}
          account={account} data={data}
          open={action => { setError(''); setPanel({ kind: 'organization', action }) }}
          invite={initial => { setError(''); setPanel({ kind: 'invite', initial }) }} />}
        {data && (tab === 'people' || tab === 'invitations') && <Directory key={tab + directoryVersion} tab={tab} data={data} userId={session.user.id} pending={pending}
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
      {panel.kind === 'organization' && <OrganizationPanel account={account} data={data} action={panel.action} {...controls} />}
      {panel.kind === 'invite' && data && <CreateInvitation data={data} initial={panel.initial} {...controls} />}
      {panel.kind === 'ready' && <InvitationReady {...panel} {...controls} />}
      {person && data && <PersonDetails person={person} data={data} self={person.id === session.user.id} {...controls} />}
      {invitation && data && <InvitationDetails invitation={invitation} data={data} {...controls} />}
      {panel.kind === 'review' && draft && data && <PolicyReview data={data} draft={draft} {...controls} />}
      {panel.kind === 'discard' && <>
        <DrawerTitle>Discard changes?</DrawerTitle>
        <p>Your sign-in policy has unsaved changes.</p>
        <Actions label="Discard changes" critical cancel={close} confirm={() => navigate(panel.destination)} />
      </>}
    </Drawer>}
  </div>
}

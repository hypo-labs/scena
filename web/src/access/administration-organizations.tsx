import { ArrowLeft, Building2, ChevronRight, Mail, Plus, Settings2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { ReviewButton, ReviewSelect } from '../ui/review-controls'
import { HostedError, loadRoster, type AdmissionOverview } from './hosted-api'
import type { HostedAccount } from './hosted-app'
import { managesOrganization, membershipRoles, membershipSource, organizationPath, type LabeledOrganization, type Roster, type RosterMember } from './organizations'
import { Actions, DrawerTitle, Note, plural, type Controls } from './administration-controls'
import { duplicateIdentities, Profile } from './administration-directory'
import { AddAccounts, EditMembership } from './administration-members'
import { AutomaticRule, AutomaticMembers, automaticMembers } from './administration-workspace'

export type OrganizationAction =
  | { kind: 'create' }
  | { kind: 'default', org: LabeledOrganization, clear: boolean }
  | { kind: 'owner', org: LabeledOrganization }
  | { kind: 'add' | 'rule' | 'cleanup', org: LabeledOrganization, roster: Roster }
  | { kind: 'edit', org: LabeledOrganization, roster: Roster, member: RosterMember }

type DirectoryProps = {
  account: HostedAccount
  data?: AdmissionOverview
  organizations: LabeledOrganization[]
  selected?: string
  select: (id?: string) => void
  open: (action: OrganizationAction) => void
  invite: (id: string) => void
}

export function OrganizationDirectory({ organizations, selected, select, account, data, open, invite }: DirectoryProps) {
  const org = organizations.find(item => item.id === selected)
  const counts = new Map<string, number>()
  for (const item of data?.memberships ?? []) counts.set(item.organization_id, (counts.get(item.organization_id) ?? 0) + 1)
  if (!org) return <>
    <div className="admin-overview">
      <div><h3>Organizations</h3><p>Each organization has its own members, reviews, and canvases.</p></div>
      {data && <ReviewButton className="admin-outline" onClick={() => open({ kind: 'create' })}>
        <Plus size={17} aria-hidden />Create organization
      </ReviewButton>}
    </div>
    <div className="admin-org-list">
      {organizations.map(item => <button key={item.id} className="admin-org-card" onClick={() => select(item.id)}>
        <Building2 size={21} aria-hidden />
        <span><strong>{item.label}</strong><small className="block">
          {data && plural(counts.get(item.id) ?? 0, 'member') + ' · '}
          {item.role ? membershipRoles[item.role] : 'No membership'}
        </small></span>
        {data?.default_organization_id === item.id && <span className="admin-chip">Default</span>}
        <ChevronRight size={18} aria-hidden />
      </button>)}
    </div>
    {!organizations.length && <p className="admin-empty">No organizations yet.</p>}
  </>

  const isDefault = data?.default_organization_id === org.id
  const current = organizations.find(item => item.id === data?.default_organization_id)
  const needsOwner = data && !data.memberships.some(item => item.organization_id === org.id && item.role === 'owner')
  const settings = data && <>
    <section className="admin-org-card">
      <h3>Default organization</h3>
      <p>{current ? <>Invitations preselect <strong>{current.label}</strong> when the sender can add members there.</>
        : 'Invitations start with Instance only.'}</p>
      <ReviewButton className="admin-outline" onClick={() => open({ kind: 'default', org, clear: isDefault })}>
        {isDefault ? 'Clear default' : 'Set as default'}
      </ReviewButton>
    </section>
    {needsOwner && <section className="admin-org-card">
      <h3>Organization owner</h3>
      <p>This organization needs an owner.</p>
      <ReviewButton className="admin-outline" onClick={() => open({ kind: 'owner', org })}>Assign first owner</ReviewButton>
    </section>}
  </>
  return <>
    <ReviewButton onClick={() => select()}><ArrowLeft size={17} aria-hidden /> All organizations</ReviewButton>
    <div className="admin-org-heading"><h2>{org.label}</h2>{isDefault && <span className="admin-chip">Default</span>}</div>
    <div className="admin-org-detail">
      {managesOrganization(org)
        ? <ManagedOrganization key={org.id} org={org} account={account} open={open}
          invite={data?.organizations.some(item => item.id === org.id && item.can_invite) ? invite : undefined}
          settings={settings} />
        : <>
          <Note>Only organization owners and administrators can manage members and view automatic membership settings.</Note>
          <div className="admin-stack">{settings}</div>
        </>}
    </div>
  </>
}

function ManagedOrganization({ org, account, open, invite, settings }: {
  org: LabeledOrganization, account: HostedAccount, open: DirectoryProps['open'], invite?: DirectoryProps['invite'], settings: ReactNode,
}) {
  const [result, setResult] = useState<{ org: LabeledOrganization, roster?: Roster }>()
  const [attempt, setAttempt] = useState(0)
  const { onSessionEnded } = account
  useEffect(() => {
    const controller = new AbortController()
    void loadRoster(org, controller.signal).then(roster => {
      if (!controller.signal.aborted) setResult({ org, roster })
    }).catch(reason => {
      if (controller.signal.aborted) return
      if (reason instanceof HostedError && reason.status === 401) onSessionEnded()
      else setResult({ org })
    })
    return () => controller.abort()
  }, [org, attempt, onSessionEnded])

  if (result?.org !== org) return <p role="status">Loading members…</p>
  const { roster } = result
  if (!roster) return <div><Note warning>Could not load members. Check your access and try again.</Note>
    <ReviewButton onClick={() => { setResult(undefined); setAttempt(value => value + 1) }}>Try again</ReviewButton>
  </div>
  const automatic = automaticMembers(roster)
  const former = automatic.filter(item => item.source_domain !== roster.workspace_domain)
  const duplicates = duplicateIdentities(roster.people)
  const owners = roster.people.filter(item => item.role === 'owner').length
  return <>
    <section className="admin-org-card">
      <div className="admin-split">
        <h3>Members <small>{roster.people.length}</small></h3>
        <div className="flex flex-wrap gap-1">
          <ReviewButton className="admin-outline" onClick={() => open({ kind: 'add', org, roster })}>
            <Plus size={17} aria-hidden /> Add accounts
          </ReviewButton>
          {invite && <ReviewButton onClick={() => invite(org.id)}><Mail size={16} aria-hidden /> Invite</ReviewButton>}
        </div>
      </div>
      <div>
        {roster.people.map(member => {
          const locked = member.role === 'owner' && (roster.role !== 'owner' || owners === 1)
          return <div key={member.id} className="admin-split admin-roster-member">
            <Profile person={member} self={member.id === account.session.user.id} identify={duplicates.has(member.id)} />
            <div className="flex items-center gap-2">
              <span>{membershipRoles[member.role]}<small className="block">{membershipSource(member)}</small></span>
              {!locked && <ReviewButton aria-label={'Edit membership for ' + (member.name || member.email || member.id) + (duplicates.has(member.id) ? ' · ' + member.id : '')}
                onClick={() => open({ kind: 'edit', org, roster, member })}>Edit</ReviewButton>}
            </div>
          </div>
        })}
      </div>
      {owners === 1 && roster.role === 'owner' && <small>Assign another owner before removing or changing the only owner.</small>}
    </section>
    <div className="admin-stack">
      {settings}
      <section className="admin-org-card">
        <div className="admin-split">
          <h3>Automatic membership</h3>
          <span className="admin-chip">{roster.workspace_domain ? 'On' : 'Off'}</span>
        </div>
        <p>{roster.workspace_domain
          ? <>People join on sign-in when Google verifies their Workspace domain as <strong>{roster.workspace_domain}</strong>.</>
          : roster.google_workspace ? 'Add people on sign-in with a verified Google Workspace domain.'
            : 'Configure Google sign-in to enable automatic membership.'}</p>
        {roster.role === 'owner' ? (roster.google_workspace || roster.workspace_domain) &&
          <ReviewButton className="admin-outline" onClick={() => open({ kind: 'rule', org, roster })}>
            <Settings2 size={17} aria-hidden /> Configure rule
          </ReviewButton> : <small>Only owners can change this rule.</small>}
        {!!automatic.length && <>
          <p>{former.length ? plural(former.length, 'member') + ' from previous rules still ' + (former.length === 1 ? 'has' : 'have') + ' access.'
            : plural(automatic.length, 'member') + ' joined automatically.'}</p>
          <ReviewButton className="admin-outline" onClick={() => open({ kind: 'cleanup', org, roster })}>
            Review automatic members
          </ReviewButton>
        </>}
      </section>
    </div>
  </>
}

export function OrganizationPanel({ action, account, data, ...controls }: Controls & {
  action: OrganizationAction, account: HostedAccount, data?: AdmissionOverview,
}) {
  const { save, error, busy, close } = controls
  switch (action.kind) {
    case 'create':
    case 'owner':
      return <CreateOrganization {...controls} data={data} userId={account.session.user.id}
        org={action.kind === 'owner' ? action.org : undefined} />
    case 'default':
      return <>
        <DrawerTitle busy={busy}>{action.clear ? 'Clear default?' : 'Set as default?'}</DrawerTitle>
        <p>{action.clear ? <>Clear <strong>{action.org.label}</strong> as the default. New invitations will start with Instance only.</>
          : <>New invitations preselect <strong>{action.org.label}</strong> for administrators who can add members there.</>}</p>
        <p>Existing invitations, memberships and publishing destinations stay the same.</p>
        <Actions label={action.clear ? 'Clear default' : 'Set as default'} busy={busy} error={error} cancel={close}
          confirm={() => save({ path: '/default-organization', payload: { organization_id: action.clear ? null : action.org.id },
            message: 'Default organization updated.' })} />
      </>
    case 'add': return <AddAccounts {...controls} {...action} data={data} account={account} />
    case 'edit': return <EditMembership {...controls} {...action} userId={account.session.user.id} />
    case 'rule': return <AutomaticRule {...controls} {...action} />
    case 'cleanup': return <AutomaticMembers {...controls} {...action} />
  }
}

function CreateOrganization({ data, userId, org, save, close, busy, error }: Controls & {
  data?: AdmissionOverview, userId: string, org?: LabeledOrganization,
}) {
  const [name, setName] = useState('')
  const duplicates = duplicateIdentities(data?.people ?? [])
  const duplicate = data?.organizations.some(item => item.name === name.trim())
  const title = org ? 'Assign first owner' : 'Create organization'
  return <>
    <DrawerTitle busy={busy}>{title}</DrawerTitle>
    <form onSubmit={event => {
      event.preventDefault()
      const owner = String(new FormData(event.currentTarget).get('owner'))
      if (org) save({ path: `${organizationPath(org)}/members/${encodeURIComponent(owner)}`, payload: { role: 'owner' },
        message: 'Owner assigned.' })
      else if (name.trim() && !duplicate) save({ path: '/organizations',
        payload: { name: name.trim(), owner_id: owner, require_new_name: true }, message: 'Organization created.' })
    }}>
      <div className="admin-stack admin-block">
        {org ? <p>Choose an owner for {org.label}.</p> : <label className="admin-label">Organization name
          <input className="admin-field" maxLength={120} required value={name} disabled={busy}
            onChange={event => setName(event.target.value)} />
        </label>}
        {duplicate && <Note warning>Choose a different organization name.</Note>}
        <label className="admin-label">Owner
          <ReviewSelect name="owner" defaultValue={userId} required disabled={busy}>
            {data?.people.filter(person => !person.disabled).map(person =>
              <option key={person.id} value={person.id}>{person.name} · {person.email ?? person.id}{person.email && duplicates.has(person.id) && ' · ' + person.id}{person.id === userId && ' (you)'}</option>)}
          </ReviewSelect>
        </label>
        <Note>Owners can add and remove members, assign roles and configure automatic membership.</Note>
      </div>
      <Actions label={title} busy={busy} disabled={!org && (!name.trim() || duplicate)} cancel={close} error={error} />
    </form>
  </>
}

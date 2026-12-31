import { instanceName } from '../instance'
import { useEffect, useRef, useState } from 'react'
import { UserMinus } from 'lucide-react'
import { Button, Select, TextField } from '../ui/controls'
import { HostedError, lookupAccount, type AdmissionOverview } from './hosted-api'
import type { HostedAccount } from './hosted-app'
import { membershipRoles, membershipSource, organizationPath, type Account, type LabeledOrganization, type Roster, type RosterMember } from './organizations'
import { ActionRow, Actions, DrawerTitle, Note, plural, validDomain, type Controls } from './administration-controls'
import { duplicateIdentities, Profile } from './administration-directory'

type MemberProps = Controls & { org: LabeledOrganization, roster: Roster }
export function AddAccounts({ org, roster, account, data, busy, error, close, save }: MemberProps & {
  account: HostedAccount, data?: AdmissionOverview,
}) {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Account[]>([])
  const [matches, setMatches] = useState<Account[]>()
  const [searching, setSearching] = useState(false)
  const [failure, setFailure] = useState('')
  const search = useRef<AbortController | null>(null)
  useEffect(() => () => search.current?.abort(), [])

  const members = new Set(roster.people.map(person => person.id))
  const chosen = new Set(selected.map(person => person.id))
  const needle = query.trim().toLowerCase()
  const results = data ? data.people.filter(person => !person.disabled &&
    (person.name + ' ' + (person.email ?? '')).toLowerCase().includes(needle)) : matches
  const available = results?.filter(person => !members.has(person.id) && !chosen.has(person.id))

  async function lookup() {
    if (searching || busy) return
    if (!validDomain(needle.split('@')[1] ?? '')) {
      setFailure('Enter a complete email address.')
      return
    }
    const controller = new AbortController()
    search.current = controller
    setSearching(true)
    setFailure('')
    setMatches(undefined)
    try {
      const people = await lookupAccount(account.session, org, needle, controller.signal)
      if (!controller.signal.aborted) setMatches(people)
    } catch (reason) {
      if (controller.signal.aborted) return
      if (reason instanceof HostedError && reason.status === 401) account.onSessionEnded()
      else setFailure('Could not look up this email. Check your access and try again.')
    } finally {
      if (!controller.signal.aborted) setSearching(false)
    }
  }

  function choice(person: Account, checked: boolean) {
    return <label key={person.id} className="admin-check">
      <input type="checkbox" checked={checked} disabled={busy || (!checked && selected.length >= 500)}
        onChange={() => setSelected(checked ? selected.filter(item => item.id !== person.id) : [...selected, person])} />
      <span><Profile person={person} /><small className="block">{person.issuer} · {person.id}</small></span>
    </label>
  }

  return <>
    <DrawerTitle busy={busy}>Add accounts</DrawerTitle>
    <p>Add existing accounts to <strong>{org.label}</strong>. Adding someone again restores their membership.</p>
    <form className="admin-block admin-stack" onSubmit={event => { event.preventDefault(); if (!data) void lookup() }}>
      <label className="admin-label">{data ? 'Search by name or email' : 'Exact verified email'}
        <TextField type={data ? 'search' : 'email'} autoComplete="off" autoCapitalize="none"
          value={query} required={!data} disabled={busy || searching} maxLength={254}
          onChange={event => { setQuery(event.target.value); setMatches(undefined); setFailure('') }} />
      </label>
      {!data && <Button size="form" className="admin-outline" type="submit" disabled={busy || searching}>
        {searching ? 'Looking up…' : 'Look up'}
      </Button>}
    </form>
    {failure && <Note warning>{failure}</Note>}
    {!!selected.length && <>
      <h3>{selected.length} selected</h3>
      <div className="admin-picker">{selected.map(person => choice(person, true))}</div>
      {selected.length === 500 && <Note>Add up to 500 accounts at a time.</Note>}
    </>}
    {available && (available.length ? <>
      <h3>Available accounts</h3>
      <div className="admin-picker">{available.map(person => choice(person, false))}</div>
    </> : <p role="status">{results?.some(person => members.has(person.id))
      ? 'Matching accounts already belong to this organization.' : 'No other matching accounts.'}</p>)}
    <Note>Members can publish and open reviews and canvases shared with {org.label}.</Note>
    <Actions label="Add selected" busy={busy} disabled={!selected.length || searching} error={error} cancel={close}
      confirm={() => save({ path: `${organizationPath(org)}/members`, payload: { user_ids: selected.map(person => person.id) },
        message: plural(selected.length, 'account') + ' added to ' + org.label + '.' })} />
  </>
}

export function RemovalNote() {
  return <Note warning>Removed members lose organization access. Direct grants remain. {instanceName} skips future automatic joins
    and revokes pending invitations for this organization. You can add these accounts again.</Note>
}

export function EditMembership({ org, roster, member, userId, busy, error, close, save }: MemberProps & {
  member: RosterMember, userId: string,
}) {
  const [role, setRole] = useState(member.role)
  const [removing, setRemoving] = useState(false)
  const self = member.id === userId
  const identify = duplicateIdentities(roster.people).has(member.id)
  const path = `${organizationPath(org)}/members/${encodeURIComponent(member.id)}` as const
  const expected = { role: member.role, source: member.source, source_domain: member.source_domain }
  const back = () => setRemoving(false)
  if (removing) return <>
    <DrawerTitle key="remove" back={back} busy={busy}>Remove member?</DrawerTitle>
    <p>Remove this account from {org.label}?</p>
    <div className="admin-rule"><Profile person={member} self={self} identify={identify} /></div>
    <RemovalNote />
    <Actions label="Remove member" critical busy={busy} error={error} cancel={back}
      confirm={() => save({ path, payload: { role: null, expected }, message: 'Member removed from ' + org.label + '.' })} />
  </>

  const manual = member.source === 'workspace' && role === member.role
  return <>
    <DrawerTitle key="edit" busy={busy}>Edit membership</DrawerTitle>
    <p>{org.label} · {membershipSource(member)}</p>
    <div className="admin-rule"><Profile person={member} self={self} identify={identify} /></div>
    <label className="admin-label">Organization role
      <Select disabled={busy} value={role}
        onChange={event => setRole(event.target.value as typeof role)}>
        {(Object.keys(membershipRoles) as (keyof typeof membershipRoles)[])
          .filter(key => key !== 'owner' || roster.role === 'owner')
          .map(key => <option value={key} key={key}>{membershipRoles[key]}</option>)}
      </Select>
    </label>
    <div className="admin-block">
      {manual ? <Note>Keep this account as a manual member. Removing automatic members will no longer affect it.</Note>
        : self && role !== member.role ? <Note warning>You will lose {role === 'member' ? 'membership management' : 'owner'} permissions.</Note>
          : <Note>{role === 'owner' ? 'Owners can assign owners and configure automatic membership.'
            : role === 'admin' ? 'Administrators can manage members and other administrators.'
              : 'Members can publish and open shared reviews and canvases.'}</Note>}
    </div>
    <ActionRow icon={UserMinus} critical title="Remove from organization" detail="Keep this account on the instance."
      onClick={() => { if (!busy) setRemoving(true) }} />
    <Actions label={manual ? 'Make manual member' : 'Save changes'} busy={busy} disabled={!manual && role === member.role}
      error={error} cancel={close} confirm={() => save({ path, payload: { role, expected }, message: 'Membership updated.' })} />
  </>
}

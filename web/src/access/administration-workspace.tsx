import { instanceName } from '../instance'
import { useState } from 'react'
import { Select, TextField } from '../ui/controls'
import { organizationPath, type LabeledOrganization, type Roster } from './organizations'
import { Actions, DrawerTitle, Note, plural, validDomain, type Controls } from './administration-controls'
import { duplicateIdentities, Profile } from './administration-directory'
import { RemovalNote } from './administration-members'

type WorkspaceProps = Controls & { org: LabeledOrganization, roster: Roster }
export function automaticMembers(roster: Roster) {
  return roster.people.filter(member => member.role === 'member' && member.source === 'workspace')
}

export function AutomaticRule({ org, roster, busy, error, close, save }: WorkspaceProps) {
  const current = roster.workspace_domain
  const [enabled, setEnabled] = useState(!!current)
  const [domain, setDomain] = useState(current ?? '')
  const [invalid, setInvalid] = useState(false)
  const next = enabled ? domain.trim().toLowerCase() : null
  const duplicates = duplicateIdentities(roster.people)
  const affected = automaticMembers(roster).filter(member => member.source_domain === current)

  return <>
    <DrawerTitle busy={busy}>Automatic membership</DrawerTitle>
    <p>Apply this rule to {org.label} after sign-in. It does not change who can sign in.</p>
    <form onSubmit={event => {
      event.preventDefault()
      if (next === current) return
      if (next !== null && !validDomain(next)) return setInvalid(true)
      save({ path: `${organizationPath(org)}/workspace`, payload: { domain: next },
        message: current ? 'Rule updated. Existing members keep access.' : 'Automatic membership enabled.' })
    }}>
      <div className="admin-stack admin-block">
        <label className="admin-label">Google Workspace rule
          <Select value={enabled ? 'on' : 'off'} disabled={busy}
            onChange={event => { setEnabled(event.target.value === 'on'); setInvalid(false) }}>
            <option value="off">Off</option>
            <option value="on" disabled={!roster.google_workspace}>On</option>
          </Select>
        </label>
        {enabled && <>
          <label className="admin-label">Verified Workspace domain
            <TextField value={domain} required disabled={busy || !roster.google_workspace} maxLength={253}
              autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="example.org" aria-invalid={invalid}
              onChange={event => { setDomain(event.target.value); setInvalid(false) }} />
          </label>
          {invalid && <span role="alert" className="admin-error">Enter a domain like example.org, without @ or https://.</span>}
          <p>New and existing accounts join at their next browser or CLI sign-in when Google verifies this exact domain.
            An email address alone does not qualify. Removed members stay excluded.</p>
          <Note warning>Members can publish and open existing reviews and canvases shared with <strong>{org.label}</strong>,
            including artifacts shared through canvases.</Note>
          <Note>People in multiple organizations must use <code>--organization</code> to publish new reviews from the CLI.
            Update scripts that assume a single organization.</Note>
        </>}
        {current && next !== current && <>
          <p>{instanceName} will stop adding members from {current}. Existing members keep access.
            You can review and remove automatic members separately.</p>
          {!!affected.length && <div className="admin-picker">
            {affected.map(member => <Profile person={member} identify={duplicates.has(member.id)} key={member.id} />)}
          </div>}
        </>}
      </div>
      <Actions label="Save rule" busy={busy} disabled={next === current} error={error} cancel={close} />
    </form>
  </>
}

export function AutomaticMembers({ org, roster, busy, error, close, save }: WorkspaceProps) {
  const [selected, setSelected] = useState<string[]>([])
  const [confirming, setConfirming] = useState(false)
  const duplicates = duplicateIdentities(roster.people)
  const people = automaticMembers(roster)
  const chosen = people.filter(person => selected.includes(person.id))
  const back = () => setConfirming(false)

  if (confirming) return <>
    <DrawerTitle key="confirm" busy={busy} back={back}>Remove {plural(chosen.length, 'member')}?</DrawerTitle>
    <p>Remove these accounts from {org.label}?</p>
    <div className="admin-picker">{chosen.map(person => <Profile person={person} identify={duplicates.has(person.id)} key={person.id} />)}</div>
    <RemovalNote />
    <Actions label="Confirm removal" critical busy={busy} cancel={back} error={error}
      confirm={() => save({ path: `${organizationPath(org)}/workspace/removals`,
        payload: { members: chosen.map(person => ({ user_id: person.id, source_domain: person.source_domain })) },
        message: plural(chosen.length, 'member') + ' removed from ' + org.label + '.' })} />
  </>

  return <>
    <DrawerTitle key="review" busy={busy}>Automatic members</DrawerTitle>
    <p>Choose up to 500 members to remove from {org.label}. Everyone else keeps access.</p>
    <div className="admin-picker">
      {people.map(person => {
        const checked = selected.includes(person.id)
        return <label className="admin-check" key={person.id}>
          <input type="checkbox" disabled={busy || (!checked && chosen.length >= 500)} checked={checked}
            onChange={() => setSelected(checked ? selected.filter(id => id !== person.id) : [...selected, person.id])} />
          <span><Profile person={person} identify={duplicates.has(person.id)} /><small>{person.source_domain} · {
            roster.workspace_domain === person.source_domain ? 'Current rule' : 'Previous rule'
          }</small></span>
        </label>
      })}
    </div>
    <Actions label="Remove selected" critical disabled={!chosen.length} busy={busy} cancel={close} confirm={() => setConfirming(true)} />
  </>
}

import { ChevronDown, ChevronRight, ListFilter, Mail, MailCheck, Search, ShieldCheck, UserRound, X } from 'lucide-react'
import { useRef, useState } from 'react'
import { ReviewButton } from '../ui/review-controls'
import type { AdmissionInvitation, AdmissionMember, Person, Provider } from './hosted-api'
import type { AdministrationData } from './organizations'
import { plural } from './administration-controls'

export function invitationStatus(item: AdmissionInvitation) {
  if (item.used_at !== null) return 'Accepted'
  if (item.revoked_at !== null) return 'Revoked'
  return item.expires_at * 1000 <= Date.now() ? 'Expired' : 'Pending'
}

export function invitationScope(item: AdmissionInvitation, organizations: ReadonlyMap<string, string>) {
  if (item.review_invitation) return 'Review invitation'
  if (item.organization_id === null) return 'Instance only'
  return organizations.get(item.organization_id) ?? `${item.organization_name} (${item.organization_id})`
}

export function expiration(item: AdmissionInvitation) {
  return new Date(item.expires_at * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function providerName(providers: Provider[], id: string) {
  return providers.find(provider => provider.id === id)?.label || id
}

export function personName(person: Person) {
  return person.name || person.email || 'Unnamed account'
}

export function Avatar({ person }: { person: Person }) {
  const initials = personName(person).trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase()
  const tint = Array.from(person.id).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 8
  return <span className="admin-avatar" data-tint={tint} aria-hidden>{initials}</span>
}

// An email can identify more than one account, even on the same provider.
export function duplicateIdentities(people: Person[]) {
  const seen = new Map<string, string>()
  const duplicates = new Set<string>()
  for (const person of people) {
    const key = (person.email || personName(person)).toLowerCase()
    const previous = seen.get(key)
    if (previous !== undefined) {
      duplicates.add(previous)
      duplicates.add(person.id)
    }
    seen.set(key, person.id)
  }
  return duplicates
}

export function Profile({ person, self, identify }: { person: Person, self?: boolean, identify?: boolean }) {
  return <span className="admin-profile">
    <Avatar person={person} />
    <span><strong>{personName(person)}{self && <span className="admin-you">You</span>}</strong>
      {person.email && <small>{person.email}</small>}{identify && <small>{person.id}</small>}</span>
  </span>
}

export function Role({ admin }: { admin: boolean }) {
  const Icon = admin ? ShieldCheck : UserRound
  return <span className="admin-role" data-admin={admin}><Icon size={17} aria-hidden />{admin ? 'Administrator' : 'User'}</span>
}

export function Status({ value }: { value: string }) {
  return <span className="admin-status" data-status={value}>{value}</span>
}

const peopleFilters: Record<string, (person: AdmissionMember) => boolean> = {
  Active: person => !person.disabled,
  Administrators: person => person.admin,
  Users: person => !person.admin,
  Workspace: person => person.admission_source === 'domain',
  Disabled: person => person.disabled,
}

export function Directory({ tab, data, pending, userId, open }: {
  tab: 'people' | 'invitations', data: AdministrationData, pending?: number, userId: string, open: (id: string) => void,
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const people = tab === 'people'
  const filters = people ? Object.keys(peopleFilters) : ['Pending', 'Accepted', 'Expired', 'Revoked']
  const duplicates = duplicateIdentities(data.people)
  const active = data.people.filter(person => !person.disabled)
  const headings = people ? ['Person', 'Instance role', 'Status', 'Access via', 'Organizations']
    : ['Recipient', 'Organization', 'Provider', 'Expires', 'Status']
  const organizations = new Map(data.organizations.map(org => [org.id, org.label]))
  const memberships = new Map<string, string[]>()
  for (const { user_id, organization_id } of data.memberships) {
    const ids = memberships.get(user_id) ?? []
    ids.push(organization_id)
    memberships.set(user_id, ids)
  }
  const needle = query.trim().toLowerCase()
  const rows = people ? data.people.filter(person =>
    (person.name + ' ' + (person.email ?? '')).toLowerCase().includes(needle) &&
    (!filter || peopleFilters[filter]?.(person))).map(person =>
      <button key={person.id} className="admin-entry" data-disabled={person.disabled} onClick={() => open(person.id)}>
        <Profile person={person} self={person.id === userId} identify={duplicates.has(person.id)} />
        <Role admin={person.admin} />
        <Status value={person.disabled ? 'Disabled' : 'Active'} />
        <span className="admin-via">{person.admission_source === 'domain' ? 'Workspace' : 'Individual'}</span>
        <span className="admin-memberships">{memberships.get(person.id)?.map(id =>
          <span key={id} className="admin-chip">{organizations.get(id) ?? id}</span>) ?? <small>Instance only</small>}</span>
        <ChevronRight size={17} aria-hidden />
      </button>)
    : data.invitations.filter(item => item.email.toLowerCase().includes(needle) &&
      (!filter || invitationStatus(item) === filter)).map(item => {
      const state = invitationStatus(item)
      const Icon = state === 'Accepted' ? MailCheck : Mail
      const provider = providerName(data.providers, item.provider)
      const dated = state === 'Pending' || state === 'Expired'
      return <button key={item.id} className="admin-entry" onClick={() => open(item.id)}>
        <span className="admin-profile">
          <span className="admin-avatar"><Icon size={19} aria-hidden /></span>
          <span><strong>{item.email}</strong>
            <small className="admin-compact">{provider}{dated && ' · ' + (state === 'Pending' ? 'Expires ' : 'Expired ') + expiration(item)}</small>
          </span>
        </span>
        <span className="admin-scope">{invitationScope(item, organizations)}</span>
        <span className="admin-provider">{provider}</span>
        <span className="admin-expires">{dated ? expiration(item) : '—'}</span>
        <Status value={state} />
        <ChevronRight size={17} aria-hidden />
      </button>
    })

  function clear() {
    setQuery('')
    search.current?.focus()
  }

  return <>
    <div className="admin-overview">
      <div>
        <h3>{people ? 'Instance directory' : 'Instance invitations'}</h3>
        <p>{people ? plural(active.length, 'active account') + ' · ' + plural(active.filter(p => p.admin).length, 'administrator')
          : pending + ' pending · Links expire after seven days'}</p>
      </div>
      <div className="admin-tools">
        <div className="admin-search">
          <Search size={20} aria-hidden />
          <input ref={search} aria-label={'Search ' + tab} placeholder={people ? 'Search by name or email' : 'Search by email'}
            value={query} autoComplete="off" autoCapitalize="off" spellCheck={false} onChange={event => setQuery(event.target.value)} />
          {query && <ReviewButton aria-label="Clear search" onClick={clear}><X size={17} aria-hidden /></ReviewButton>}
        </div>
        <div className="admin-choice" data-selected={!!filter}>
          <ChevronDown size={17} aria-hidden /><ListFilter size={19} aria-hidden />
          <select aria-label={'Filter ' + tab} value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="">{people ? 'Everyone' : 'All invitations'}</option>
            {filters.map(value => <option key={value}>{value}</option>)}
          </select>
        </div>
      </div>
    </div>
    {rows.length ? <div className="admin-rows" data-tab={tab}>
      <div className="admin-entry admin-head" aria-hidden>{headings.map(label => <span key={label}>{label}</span>)}</div>
      {rows}
    </div> : <div className="admin-empty">
      {query || filter ? <>
        <Search size={27} aria-hidden /><h3>No matches</h3>
        <p>Try another name or email, or clear the filter.</p>
        <ReviewButton onClick={() => { clear(); setFilter('') }}>Clear search and filter</ReviewButton>
      </> : <p>{people ? 'No accounts yet.' : 'No invitations yet.'}</p>}
    </div>}
    <p role="status" className="admin-summary">{(query || filter) && plural(rows.length, 'result') + (filter ? ' · ' + filter : '')}</p>
  </>
}

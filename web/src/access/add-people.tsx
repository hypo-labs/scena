import { Search } from 'lucide-react'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { ReviewButton } from '../ui/review-controls'
import { duplicateIdentities, Person } from './access-person'
import { RoleSelect, roleDescriptions, canvasRoleDescriptions } from './access-controls'
import { searchPeople } from './hosted-api'
import type { Person as Identity, Role } from './hosted-api'

export function AddPeople({ resourceAccess, canvas, phone, known, unavailable, selected, setSelected, role, setRole, canChange, onGrant, onInvite, onError }: {
  resourceAccess: string, canvas: boolean, phone: boolean, known: Identity[], unavailable: ReadonlySet<string>, selected: Identity[],
  setSelected: (value: Identity[]) => void, role: Role, setRole: (value: Role) => void,
  canChange: boolean, onGrant: () => void, onInvite: (email: string) => void, onError: (error: unknown) => void,
}) {
  const search = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ query: string, people: Identity[] }>()
  const [failedQuery, setFailedQuery] = useState<string>()
  const reportError = useEffectEvent(onError)
  const term = query.trim()
  useLayoutEffect(() => {
    if (!phone) search.current?.focus()
  }, [phone])
  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const people = await searchPeople(term, controller.signal, resourceAccess)
        if (!controller.signal.aborted) {
          setResult({ query: term, people })
          setFailedQuery(undefined)
        }
      } catch (error) {
        if (controller.signal.aborted) return
        setFailedQuery(term)
        reportError(error)
      }
    }, term ? 180 : 0)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [term, resourceAccess])

  const matches = result?.query === term ? result.people.filter(person => !unavailable.has(person.id)) : []
  const visible = [...new Map([...matches, ...selected].map(person => [person.id, person])).values()]
  const duplicates = duplicateIdentities([...known, ...visible])
  const failed = failedQuery === term
  const loading = !failed && result?.query !== term
  const externalEmail = !loading && !failed && result?.people.length === 0 && /^[^\s@]+@[^\s@]+$/.test(term)

  return <form id="access-add-form" className="access-add" onSubmit={event => {
    event.preventDefault()
    if (canChange && selected.length) onGrant()
  }}>
    <label className="access-person-search">
      <span className="sr-only">Search people by name or email</span>
      <Search aria-hidden="true" size={17} strokeWidth={1.55} />
      <input ref={search} type="search" className="review-field" value={query}
        placeholder="Search by name or email" autoComplete="off" onChange={event => setQuery(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault() }} />
    </label>
    <fieldset className="access-person-results" disabled={!canChange} aria-busy={loading}>
      <legend className="sr-only">People to add</legend>
      {visible.map(person => <label key={person.id} className="access-person-result">
        <Person person={person} identify={duplicates.has(person.id)} />
        <input type="checkbox" checked={selected.some(value => value.id === person.id)} onChange={event => {
          if (event.target.checked && term && matches.length === 1) setQuery('')
          setSelected(event.target.checked ? [...selected, person] : selected.filter(value => value.id !== person.id))
        }} />
      </label>)}
      {loading && <p className="access-no-people" role="status">Searching…</p>}
      {failed && <p className="access-no-people" role="status">Could not search the directory. Try changing your search.</p>}
      {!loading && !failed && !matches.length && !externalEmail && <p className="access-no-people" role="status">
        {term ? 'No people match your search.' : 'No more people are available in the directory.'}
      </p>}
      {externalEmail && <ReviewButton className="mt-2 text-left" onClick={() => onInvite(term)}>Invite {term}</ReviewButton>}
    </fieldset>
    <div className="access-batch-role">
      <label htmlFor="access-batch-role">{canvas ? 'Canvas' : 'Review'} role</label>
      <RoleSelect id="access-batch-role" label="Role for selected people" role={role} onRole={setRole} disabled={!canChange} />
      <span className="access-role-detail">{(canvas ? canvasRoleDescriptions : roleDescriptions)[role]}</span>
    </div>
  </form>
}

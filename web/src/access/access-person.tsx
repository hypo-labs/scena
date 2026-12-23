import type { Person as Identity } from './hosted-api'

export function personName(person: Identity, identify = false) {
  const name = person.name || person.email || 'Unnamed account'
  return identify ? `${name} · ${person.id}` : name
}

// A person can appear in multiple lists. Only distinct account IDs need disambiguation.
export function duplicateIdentities(people: Identity[]) {
  const seen = new Map<string, string>()
  const duplicates = new Set<string>()
  for (const person of people) {
    for (const value of [personName(person), person.email]) {
      if (!value) continue
      const key = value.trim().replace(/\s+/g, ' ').toLowerCase()
      const previous = seen.get(key)
      if (previous !== undefined && previous !== person.id) {
        duplicates.add(previous)
        duplicates.add(person.id)
      }
      seen.set(key, person.id)
    }
  }
  return duplicates
}

export function Person({ person, identify }: { person: Identity, identify?: boolean }) {
  const name = personName(person)
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase()
  return <span className="access-person">
    <span className="access-avatar" aria-hidden="true">{initials}</span>
    <span className="access-person-text">
      <strong>{name}</strong>
      {person.email && <span>{person.email}</span>}
      {identify && <span>Account ID · {person.id}</span>}
    </span>
  </span>
}

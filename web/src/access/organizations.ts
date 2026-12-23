import { isRecord } from '../preview/preview-protocol'
import type { AdmissionOverview, Person } from './hosted-api'

export const membershipRoles = { member: 'Member', admin: 'Administrator', owner: 'Owner' }
export type MembershipRole = keyof typeof membershipRoles
export type Organization = { id: string, name: string, role: MembershipRole | null }
export type LabeledOrganization = Organization & { label: string }
export type AdministrationData = Omit<AdmissionOverview, 'organizations'> & {
  organizations: (LabeledOrganization & { can_invite: boolean })[]
}

export function labelOrganizations<T extends Organization>(organizations: T[]) {
  const normalize = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase()
  const counts = new Map<string, number>()
  for (const org of organizations) {
    const key = normalize(org.name)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return organizations.map(org => {
    const key = normalize(org.name)
    // Reserve the prefix too, so a name cannot match another organization's generated label.
    const reserved = key === 'instance only' || key === 'review invitation' || key.startsWith('organization · ')
    const label = reserved || counts.get(key) !== 1 ? `Organization · ${org.name} (${org.id})` : org.name
    return { ...org, label }
  })
}

export type Membership = { role: MembershipRole } & (
  | { source: 'manual' | 'invitation', source_domain: null }
  | { source: 'workspace', source_domain: string }
)
export type RosterMember = Person & Membership
export type Roster = {
  people: RosterMember[]
  role: 'admin' | 'owner'
  workspace_domain: string | null
  google_workspace: boolean
}
export type Account = Person & { issuer: string }

export function managesOrganization(org: Organization) {
  return org.role === 'owner' || org.role === 'admin'
}

export function validOrganization(value: unknown): value is Organization {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
    (value.role === null || value.role === 'member' || value.role === 'admin' || value.role === 'owner')
}

export function validMembership(value: unknown): value is Membership {
  return isRecord(value) && (value.role === 'member' || value.role === 'admin' || value.role === 'owner') &&
    (value.source === 'workspace' ? value.role === 'member' && typeof value.source_domain === 'string'
      : (value.source === 'manual' || value.source === 'invitation') && value.source_domain === null)
}

export function membershipSource(member: Membership) {
  if (member.source === 'workspace') return 'Automatic · ' + member.source_domain
  return member.source === 'invitation' ? 'Invitation' : 'Manual'
}

export function organizationPath(org: Organization) {
  return `/organizations/${encodeURIComponent(org.id)}` as const
}

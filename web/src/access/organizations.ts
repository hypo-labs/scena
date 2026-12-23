import { isRecord } from '../preview/preview-protocol'
import type { Person } from './hosted-api'

export const membershipRoles = { member: 'Member', admin: 'Administrator', owner: 'Owner' }
export type MembershipRole = keyof typeof membershipRoles
export type Organization = { id: string, name: string, role: MembershipRole | null }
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

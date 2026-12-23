import { organizationPath, validMembership, validOrganization, type Account, type Membership, type Organization, type Roster, type RosterMember } from './organizations'
import { isRecord } from '../preview/preview-protocol'

export const authenticated = document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'authenticated'
export const reviewApi = '/api' + location.pathname

export type Person = { id: string, name: string, email: string | null }
export type Provider = { id: string, label: string, login_url: string }
export type Session = { user: Person & { instance_admin?: boolean }, csrf_token: string, providers?: Provider[] }
export type Role = 'viewer' | 'commenter' | 'editor'
export type Audience = 'specific' | 'organization'
export type OrganizationRole = Exclude<Role, 'editor'>
export type Capabilities = { comment: boolean, edit: boolean, manage_access: boolean }
export type Member = Person & { role: Role | null, manage_access: boolean, inherited_role?: OrganizationRole | null, canvas_sources?: { role: OrganizationRole, title?: string }[] }
export type AccessRequest = { id: string, person: Person, message?: string | null, invited_role?: Role | null }
export type Invitation = { id: string, email: string, role: Role }
export type Publication = { url: string, revision: string, title: string }
export type RequestStatus = 'none' | 'pending' | 'approved' | 'declined' | 'revoked'
export type AccessOverview = {
  organization_id: string
  organization_name: string
  audience: Audience
  organization_role: OrganizationRole
  people: Member[]
  requests: AccessRequest[]
  invitations: Invitation[]
  publication: Publication | null
  can_publish_publicly: boolean
  needs_artifact_approval?: boolean
}

export const roleLabels: Record<Role, string> = { viewer: 'Viewer', commenter: 'Commenter', editor: 'Editor' }

export { validRole } from './roles'
import { validRole } from './roles'
function validOrganizationRole(value: unknown): value is OrganizationRole {
  return value === 'viewer' || value === 'commenter'
}
export function validCapabilities(value: unknown): value is Capabilities {
  return isRecord(value) && typeof value.comment === 'boolean' &&
    typeof value.edit === 'boolean' && typeof value.manage_access === 'boolean'
}
function validPerson(value: unknown): value is Person {
  return isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string' &&
    (value.email === null || typeof value.email === 'string')
}
function sameOriginPath(value: unknown, prefix = '/'): value is string {
  if (typeof value !== 'string') return false
  try {
    const url = new URL(value, location.origin)
    return url.origin === location.origin && !url.username && !url.password && url.pathname.startsWith(prefix)
  } catch {
    return false
  }
}
function validProvider(value: unknown): value is Provider {
  return isRecord(value) && typeof value.id === 'string' && typeof value.label === 'string' &&
    sameOriginPath(value.login_url)
}
function validMember(value: unknown): value is Member {
  return isRecord(value) && (validRole(value.role) || value.role === null && (validOrganizationRole(value.inherited_role) || Array.isArray(value.canvas_sources) && value.canvas_sources.length > 0)) &&
    typeof value.manage_access === 'boolean' &&
    (value.inherited_role == null || validOrganizationRole(value.inherited_role)) &&
    (value.canvas_sources === undefined || Array.isArray(value.canvas_sources) && value.canvas_sources.every(source =>
      isRecord(source) && validOrganizationRole(source.role) && (source.title === undefined || typeof source.title === 'string'))) && validPerson(value)
}
function validAccessRequest(value: unknown): value is AccessRequest {
  return isRecord(value) && typeof value.id === 'string' && validPerson(value.person) &&
    (value.message == null || typeof value.message === 'string') &&
    (value.invited_role == null || validRole(value.invited_role))
}
function validInvitation(value: unknown): value is Invitation {
  return isRecord(value) && typeof value.id === 'string' && typeof value.email === 'string' && validRole(value.role)
}
function validPublication(value: unknown): value is Publication {
  return isRecord(value) && sameOriginPath(value.url, '/public/') && typeof value.revision === 'string' && typeof value.title === 'string'
}
function validAccess(value: unknown): value is AccessOverview {
  return isRecord(value) && (value.audience === 'specific' || value.audience === 'organization') &&
    typeof value.organization_id === 'string' && typeof value.organization_name === 'string' &&
    validOrganizationRole(value.organization_role) && Array.isArray(value.people) && value.people.every(validMember) &&
    Array.isArray(value.requests) && value.requests.every(validAccessRequest) &&
    Array.isArray(value.invitations) && value.invitations.every(validInvitation) &&
    (value.publication === null || validPublication(value.publication)) &&
    typeof value.can_publish_publicly === 'boolean' &&
    (value.needs_artifact_approval === undefined || typeof value.needs_artifact_approval === 'boolean')
}
function validRequestStatus(value: unknown): value is RequestStatus {
  return value === 'none' || value === 'pending' || value === 'approved' || value === 'declined' || value === 'revoked'
}

export class HostedError extends Error {
  constructor(readonly status: number) {
    super('Hosted request failed')
  }
}

function signalWithTimeout(signal?: AbortSignal, timeoutMs = 5000) {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}
export function hostedWrite(path: string, session: Session, payload?: object, method = 'POST', signal?: AbortSignal, timeoutMs = 5000) {
  return fetch(path, {
    method,
    referrerPolicy: 'same-origin',
    signal: signalWithTimeout(signal, timeoutMs),
    headers: { 'X-Scena-CSRF': session.csrf_token, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
    body: payload && JSON.stringify(payload),
  })
}
async function requireOk(response: Response) {
  if (!response.ok) throw new HostedError(response.status)
  return response
}
async function read(path: string, signal?: AbortSignal): Promise<unknown> {
  const response = await requireOk(await fetch(path, { signal: signalWithTimeout(signal), cache: 'no-store' }))
  return response.json()
}

export async function loadSession(signal?: AbortSignal): Promise<{ providers: Provider[], session: Session | null, setupRequired?: boolean }> {
  const data = await read('/api/auth/session', signal)
  if (!isRecord(data) || !Array.isArray(data.providers) || !data.providers.every(validProvider)) throw Error()
  if (data.authenticated === false) return { providers: data.providers, session: null, setupRequired: data.setup_required === true }
  if (data.authenticated !== true || !validPerson(data.user) || typeof data.csrf_token !== 'string') throw Error()
  return { providers: data.providers, session: { user: { ...data.user, instance_admin: 'instance_admin' in data.user && data.user.instance_admin === true }, csrf_token: data.csrf_token, providers: data.providers } }
}

export function loginUrl(provider: Provider) {
  const url = new URL(provider.login_url, location.origin)
  url.searchParams.set('return_to', location.pathname + location.search)
  return url.href
}

export async function signOut(session: Session) {
  await requireOk(await hostedWrite('/api/auth/logout', session, {}))
}

const access = reviewApi + '/access'

export async function loadAccess(signal?: AbortSignal, resourceAccess = access) {
  const data = await read(resourceAccess, signal)
  if (!validAccess(data)) throw Error()
  return data
}

export async function searchPeople(query: string, signal?: AbortSignal, resourceAccess = access) {
  const data = await read(resourceAccess + '/people?' + new URLSearchParams({ q: query }), signal)
  if (!isRecord(data) || !Array.isArray(data.people) || !data.people.every(validPerson)) throw Error()
  return data.people
}

export async function requestStatus(signal?: AbortSignal, resourceAccess = access) {
  const data = await read(resourceAccess + '/request', signal)
  if (!isRecord(data) || !validRequestStatus(data.status)) throw Error()
  return data.status
}

export async function sendRequest(session: Session, message: string, resourceAccess = access) {
  const response = await requireOk(await hostedWrite(resourceAccess + '/request', session, { message }))
  const data: unknown = await response.json()
  if (!isRecord(data) || !validRequestStatus(data.status)) throw Error()
  return data.status
}

export async function redeemInvite(session: Session, token: string, signal?: AbortSignal, resourceAccess = access) {
  const response = await requireOk(await hostedWrite(resourceAccess + '/redeem', session, { token }, 'POST', signal))
  const data: unknown = await response.json()
  if (!isRecord(data) || (data.status !== 'pending' && data.status !== 'approved')) throw Error()
  return data.status
}

export async function changeAccess(path: string, session: Session, payload?: object, method = 'POST', resourceAccess = access) {
  await requireOk(await hostedWrite(resourceAccess + path, session, payload, method))
}

export async function createInvitation(session: Session, invitee: { email: string, user_id?: string }, role: Role, resourcePath = location.pathname) {
  const response = await requireOk(await hostedWrite('/api' + resourcePath + '/access/invitations', session, { ...invitee, role }))
  const data: unknown = await response.json()
  if (!isRecord(data) || !sameOriginPath(data.url, resourcePath)) throw Error()
  const url = new URL(data.url, location.origin)
  if (url.pathname !== resourcePath || !url.searchParams.has('invite')) throw Error()
  return url.href
}

export type AdmissionMember = Person & { admin: boolean, disabled: boolean, issuer: string, admission_source: 'member' | 'domain' }
export type AdmissionInvitation = {
  id: string
  email: string
  provider: string
  expires_at: number
  used_at: number | null
  revoked_at: number | null
  organization_id: string | null
  organization_name: string | null
  review_invitation: boolean
}
export type AdmissionPolicy = { mode: 'invite' | 'domain' | 'open', domain: string | null }
type DirectoryMembership = Membership & { user_id: string, organization_id: string }
type DirectoryOrganization = Organization & { can_invite: boolean }
export type AdmissionOverview = {
  default_organization_id: string | null
  organizations: DirectoryOrganization[]
  memberships: DirectoryMembership[]
  people: AdmissionMember[]
  invitations: AdmissionInvitation[]
  providers: Provider[]
  policy: AdmissionPolicy
  impact: string
  google_workspace: boolean
}

function validAdmissionMember(value: unknown): value is AdmissionMember {
  return isRecord(value) && typeof value.admin === 'boolean' && typeof value.disabled === 'boolean' &&
    typeof value.issuer === 'string' && (value.admission_source === 'member' || value.admission_source === 'domain') && validPerson(value)
}
function validAdmissionInvitation(value: unknown): value is AdmissionInvitation {
  return isRecord(value) && typeof value.id === 'string' && typeof value.email === 'string' &&
    typeof value.review_invitation === 'boolean' &&
    (value.organization_id === null ? value.organization_name === null :
      typeof value.organization_id === 'string' && typeof value.organization_name === 'string') &&
    typeof value.provider === 'string' && typeof value.expires_at === 'number' &&
    (value.used_at === null || typeof value.used_at === 'number') && (value.revoked_at === null || typeof value.revoked_at === 'number')
}
function validAdmissionPolicy(value: unknown): value is AdmissionPolicy {
  return isRecord(value) && (value.mode === 'invite' || value.mode === 'domain' || value.mode === 'open') &&
    (value.domain === null || typeof value.domain === 'string')
}
export async function loadOrganizations(signal?: AbortSignal): Promise<Organization[]> {
  const data = await read('/api/organizations', signal)
  if (!isRecord(data) || !Array.isArray(data.organizations) || !data.organizations.every(validOrganization)) throw Error()
  return data.organizations
}

export async function loadRoster(org: Organization, signal: AbortSignal): Promise<Roster> {
  const data = await read('/api' + organizationPath(org) + '/members', signal)
  if (!isRecord(data) || (data.role !== 'admin' && data.role !== 'owner') ||
    !(data.workspace_domain === null || typeof data.workspace_domain === 'string') ||
    typeof data.google_workspace !== 'boolean' || !Array.isArray(data.people) ||
    !data.people.every((item): item is RosterMember => validPerson(item) && validMembership(item))) throw Error()
  return { role: data.role, people: data.people, workspace_domain: data.workspace_domain, google_workspace: data.google_workspace }
}

export async function lookupAccount(session: Session, org: Organization, email: string, signal: AbortSignal): Promise<Account[]> {
  const response = await requireOk(await hostedWrite('/api' + organizationPath(org) + '/lookup', session, { email }, 'POST', signal))
  const data: unknown = await response.json()
  if (!isRecord(data) || !Array.isArray(data.people) || !data.people.every((item): item is Account =>
    isRecord(item) && typeof item.issuer === 'string' && validPerson(item))) throw Error()
  return data.people
}

export async function loadAdministration(signal?: AbortSignal): Promise<AdmissionOverview> {
  const data = await read('/api/administration', signal)
  if (!isRecord(data) || !Array.isArray(data.people) || !data.people.every(validAdmissionMember) ||
    !(data.default_organization_id === null || typeof data.default_organization_id === 'string') ||
    !Array.isArray(data.organizations) || !data.organizations.every((org): org is DirectoryOrganization =>
      isRecord(org) && typeof org.can_invite === 'boolean' && validOrganization(org)) ||
    !Array.isArray(data.memberships) || !data.memberships.every((item): item is DirectoryMembership =>
      isRecord(item) && typeof item.user_id === 'string' && typeof item.organization_id === 'string' && validMembership(item)) ||
    !Array.isArray(data.invitations) || !data.invitations.every(validAdmissionInvitation) ||
    !Array.isArray(data.providers) || !data.providers.every(validProvider) ||
    !validAdmissionPolicy(data.policy) || typeof data.impact !== 'string' || typeof data.google_workspace !== 'boolean') throw Error()
  return { default_organization_id: data.default_organization_id, organizations: data.organizations, memberships: data.memberships,
    people: data.people, invitations: data.invitations, providers: data.providers,
    policy: data.policy, impact: data.impact, google_workspace: data.google_workspace }
}

export async function invitationUrl(response: Response) {
  const data: unknown = await response.json()
  if (!isRecord(data) || !sameOriginPath(data.url, '/auth/invite/')) throw Error()
  return new URL(data.url, location.origin).href
}

export async function createReviewAdmission(session: Session, email: string, provider: string, role: Role, resourcePath: string) {
  const id = resourcePath.slice('/reviews/'.length)
  const response = await requireOk(await hostedWrite('/api/administration/reviews/' + encodeURIComponent(id) + '/invitations', session, { email, provider, role }))
  return invitationUrl(response)
}

export async function loadPreviewTicket(api: string, session: Session, revision: string, preview: string, signal: AbortSignal, connect?: string) {
  const response = await requireOk(
    await hostedWrite(api + '/preview-ticket', session, { revision, connect }, 'POST', signal),
  )
  const data: unknown = await response.json()
  const url = isRecord(data) && typeof data.url === 'string' ? validatedTicket(data.url, preview) : undefined
  if (!url || new URL(url).searchParams.get("connect") !== (connect ?? null)) throw Error()
  return url
}

export function validatedTicket(url: string, preview: string) {
  try {
    const path = new URL(preview, location.origin)
    const ticket = new URL(url, location.origin)
    if (path.origin === ticket.origin && path.pathname === ticket.pathname && !ticket.username && !ticket.password &&
        !ticket.hash && /^[0-9a-f]{64}$/.test(ticket.searchParams.get('ticket') ?? '')) return ticket.href
  } catch {
    return undefined
  }
}

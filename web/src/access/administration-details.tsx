import { Ban, Check, ChevronDown, Copy, MailCheck, RotateCcw, ShieldCheck } from 'lucide-react'
import { useRef, useState } from 'react'
import { ReviewButton } from '../ui/review-controls'
import type { AdmissionInvitation, AdmissionMember } from './hosted-api'
import { managesOrganization, membershipRoles, membershipSource, type AdministrationData } from './organizations'
import { ActionRow, Actions, DrawerTitle, Note, Pair, validDomain, type Controls } from './administration-controls'
import { Avatar, Profile, Role, Status, duplicateIdentities, expiration, invitationScope, invitationStatus, personName, providerName } from './administration-directory'

export const revocation = 'Scena ends browser sessions and revokes CLI and automation credentials. Reviews and comments stay available.'

export function PersonDetails({ person, self, data, busy, error, save }: Controls & {
  person: AdmissionMember, self: boolean, data: AdministrationData,
}) {
  const [action, setAction] = useState<'role' | 'toggle'>()
  const { id, admin, disabled } = person
  const identify = duplicateIdentities(data.people).has(id)
  const memberships = data.memberships.filter(item => item.user_id === id)
  const workspace = person.admission_source === 'domain'
  const last = admin && !disabled && data.people.filter(p => p.admin && !p.disabled).length === 1
  const role = admin ? 'Remove admin role' : 'Make administrator'
  const toggle = disabled ? 'Restore access' : 'Disable access'
  const name = personName(person)

  if (!action) return <>
    <DrawerTitle key="person" icon={<Avatar person={person} />}>{name}</DrawerTitle>
    <p>{person.email}</p>
    <div className="admin-rule">
      {identify && <Pair label="Account ID">{id}</Pair>}
      <Pair label="Instance role"><Role admin={admin} /></Pair>
      <Pair label="Status"><Status value={disabled ? 'Disabled' : 'Active'} /></Pair>
      <Pair label="Access via">{workspace ? 'Google Workspace' : 'Individual account'}</Pair>
      <Pair label="Organizations">{memberships.length ? memberships.map(item =>
        <span key={item.organization_id} className="block">
          {data.organizations.find(org => org.id === item.organization_id)?.label ?? item.organization_id}
          <small className="block">{membershipRoles[item.role]} · {membershipSource(item)}</small>
        </span>) : 'Instance only'}</Pair>
    </div>
    <p className="admin-block">{disabled ? 'Restore access before changing this role.'
      : workspace ? 'Access depends on the Google Workspace domain.'
        : 'Access stays active when the Workspace domain changes.'}</p>
    {last ? <Note>You’re the last active administrator. Make another person an administrator before changing your role or disabling your account.</Note> : <>
      {!disabled && <ActionRow icon={ShieldCheck} title={role} onClick={() => setAction('role')}
        detail={admin ? 'Keep access as a user.' : 'Manage people and sign-in settings.'} />}
      <ActionRow icon={disabled ? RotateCcw : Ban} title={toggle} onClick={() => setAction('toggle')} critical={!disabled}
        detail={disabled ? 'Allow this person to sign in again.' : 'Sign out and revoke credentials.'} />
    </>}
  </>

  const back = () => setAction(undefined)
  const changeRole = action === 'role'
  const title = changeRole ? role : toggle
  const consequence = changeRole
    ? admin ? 'This person keeps their account but can no longer manage people or sign-in settings.'
      : 'This person can invite or disable people, assign administrators and change sign-in settings.'
    : disabled ? 'This person can sign in again. Revoked credentials stay invalid.' : revocation
  const result = changeRole ? admin ? ' is now a user.' : ' is now an administrator.'
    : disabled ? ' can sign in again.' : ' can no longer sign in.'
  return <>
    <DrawerTitle key="confirm" back={back} busy={busy}>{title}?</DrawerTitle>
    <div className="admin-rule"><Profile person={person} self={self} identify={identify} /></div>
    <div className="admin-stack">
      <p>{consequence}</p>
      {workspace && (changeRole || disabled) && <p>Access becomes individual and stays active if the Workspace domain changes.</p>}
      {self && <Note warning>{changeRole ? 'You’ll lose access to Administration for instance settings.' : 'You’ll lose access to Scena immediately.'}</Note>}
    </div>
    <Actions label={title} critical={!changeRole && !disabled} busy={busy} error={error} cancel={back}
      confirm={() => save({
        path: `/people/${encodeURIComponent(id)}`, self, message: name + result,
        payload: { admin: changeRole ? !admin : admin, disabled: changeRole ? disabled : !disabled, expected: { admin, disabled } },
      })} />
  </>
}

export function CreateInvitation({ data, initial, busy, error, close, save }: Controls & { data: AdministrationData, initial?: string }) {
  const organizations = data.organizations.filter(org => org.can_invite && managesOrganization(org))
  const [organization, setOrganization] = useState(() =>
    organizations.find(org => org.id === (initial ?? data.default_organization_id))?.id ?? '')
  const selected = organizations.find(org => org.id === organization)
  const [invalid, setInvalid] = useState(false)
  return <>
    <DrawerTitle busy={busy}>Invite <em>someone</em></DrawerTitle>
    <p>Create a one-time link and share it yourself. Scena won’t send an email.</p>
    <form onSubmit={event => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      const email = String(form.get('email')).trim().toLowerCase()
      const provider = String(form.get('provider'))
      if (!validDomain(email.split('@')[1] ?? '')) {
        setInvalid(true)
        event.currentTarget.querySelector('input')?.focus()
        return
      }
      save({ path: '/invitations', payload: { email, provider, organization_id: organization || null } })
    }}>
      <div className="admin-stack admin-block">
        <label className="admin-label">Email address
          <input className="admin-field" name="email" type="email" required maxLength={254} placeholder="name@example.com"
            autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={busy} aria-invalid={invalid}
            aria-describedby={invalid ? 'admin-invalid' : undefined} onChange={() => setInvalid(false)} />
        </label>
        {invalid && <span className="admin-error" role="alert" id="admin-invalid">Enter a full email address, such as name@example.com.</span>}
        <label className="admin-label">Sign-in provider
          <span className="admin-choice"><ChevronDown size={18} aria-hidden />
            <select name="provider" required disabled={busy}>
              {data.providers.map(provider => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
            </select>
          </span>
        </label>
        <label className="admin-label">Organization
          <span className="admin-choice"><ChevronDown size={18} aria-hidden />
            <select value={organization} disabled={busy} onChange={event => setOrganization(event.target.value)}>
              <option value="">Instance only</option>
              {organizations.map(org => <option key={org.id} value={org.id}>{org.label}</option>)}
            </select>
          </span>
        </label>
        <p>{selected ? <>The recipient joins <strong>{selected.label}</strong> as a member and can publish and open organization-shared reviews and canvases.</>
          : 'This invitation grants sign-in only. Automatic membership rules still apply.'}</p>
      </div>
      <Note>The recipient must use this email and provider within seven days.</Note>
      <Actions label="Create invitation" busy={busy} error={error} cancel={close} />
    </form>
  </>
}

export function InvitationReady({ email, provider, scope, link, close, busy, error }: Controls & {
  email: string, provider: string, scope: string, link: string,
}) {
  const field = useRef<HTMLInputElement>(null)
  const [copy, setCopy] = useState<'copied' | 'manual'>()
  async function copyLink() {
    field.current?.focus()
    field.current?.select()
    try {
      await navigator.clipboard.writeText(link)
      setCopy('copied')
    } catch {
      setCopy('manual')
    }
  }
  return <>
    <DrawerTitle icon={<MailCheck size={36} aria-hidden />} busy={busy}>Invitation <em>ready</em></DrawerTitle>
    <p>Share this link with <strong>{email}</strong>. They must sign in through {provider} within seven days.</p>
    <div className="admin-block">
      <Pair label="Organization">{scope}</Pair>
    </div>
    <div className="admin-block">
      <label className="admin-label">One-time link
        <input ref={field} className="admin-field" readOnly value={link} onFocus={event => event.target.select()} />
      </label>
      {copy === 'manual' && <p role="status">Link selected. Use Copy in the selection menu or press Ctrl+C or ⌘C.</p>}
    </div>
    <Note>Copy the link before you close this panel. You can revoke it later in Invitations.</Note>
    <div className="admin-actions">
      {error && <Note warning>{error}</Note>}
      <ReviewButton primary onClick={copyLink}>{copy === 'copied'
        ? <><Check size={18} aria-hidden /> Copied</> : <><Copy size={18} aria-hidden /> Copy link</>}</ReviewButton>
      <ReviewButton disabled={busy} onClick={close}>Done</ReviewButton>
    </div>
  </>
}

export function InvitationDetails({ invitation, data, save, busy, error }: Controls & {
  invitation: AdmissionInvitation, data: AdministrationData,
}) {
  const [confirming, setConfirming] = useState(false)
  const state = invitationStatus(invitation)
  const scope = invitationScope(invitation, new Map(data.organizations.map(org => [org.id, org.label])))
  const back = () => setConfirming(false)
  if (confirming) return <>
    <DrawerTitle key="confirm" back={back} busy={busy}>Revoke invitation?</DrawerTitle>
    <p>The link for <strong>{invitation.email}</strong> will stop working immediately.</p>
    <Pair label="Organization">{scope}</Pair>
    <Actions label="Revoke invitation" critical busy={busy} error={error} cancel={back}
      confirm={() => save({ path: `/invitations/${encodeURIComponent(invitation.id)}`, message: 'Invitation revoked.' })} />
  </>
  return <>
    <DrawerTitle key="invitation">Invitation</DrawerTitle>
    <p>{invitation.email}</p>
    <div className="admin-rule">
      <Pair label="Status"><Status value={state} /></Pair>
      <Pair label="Organization">{scope}</Pair>
      <Pair label="Provider">{providerName(data.providers, invitation.provider)}</Pair>
      {(state === 'Pending' || state === 'Expired') &&
        <Pair label={state === 'Expired' ? 'Expired' : 'Expires'}>{expiration(invitation)}</Pair>}
    </div>
    {state === 'Pending' ? <>
      <Note>Scena only shows the link when you create the invitation. If you lost it, revoke it and create a new one.</Note>
      <ActionRow icon={Ban} title="Revoke invitation" detail="Stop this link from working." critical onClick={() => setConfirming(true)} />
    </> : <Note>{state === 'Accepted' ? 'This one-time link has already been used. Manage the account in People.'
      : 'This link no longer works. Create another invitation to share a new link.'}</Note>}
  </>
}

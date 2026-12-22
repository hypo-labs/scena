import { Check, Link2, LockKeyhole, MailPlus, UserRoundPlus, UsersRound } from 'lucide-react'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { IconButton, PanelFilters, ReviewButton } from '../ui/review-controls'
import { Person } from './access-person'
import { RoleSelect, roleDescriptions, canvasRoleDescriptions } from './access-controls'
import { AddPeople } from './add-people'
import { changeAccess as updateAccess, createInvitation, createReviewAdmission, HostedError, loadAccess, roleLabels } from './hosted-api'
import type { AccessOverview, Member, Person as Identity, Role } from './hosted-api'
import type { HostedAccount } from './hosted-app'

type View = 'people' | 'requests'
type Subpage = 'add' | 'invite'
function inheritedRole(person: Member): Role | undefined {
  if (person.inherited_role === 'commenter' || person.canvas_sources?.some(source => source.role === 'commenter')) return 'commenter'
  if (person.inherited_role || person.canvas_sources?.length) return 'viewer'
}

function effectiveRole(person: Member): Role {
  if (person.role === 'editor') return 'editor'
  if (person.role === 'commenter' || inheritedRole(person) === 'commenter') return 'commenter'
  return 'viewer'
}

type PublicationConfirmation = { action: 'publish', revision: string, title: string } | { action: 'withdraw' }
export function ManageAccess({ account, resourcePath = location.pathname, title, revision = '', phone, onAccessChanged, onClose }: {
  account: Pick<HostedAccount, 'session' | 'onSessionEnded'>, resourcePath?: string, title: string, revision?: string, phone: boolean, onAccessChanged: () => void, onClose: () => void,
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const copyField = useRef<HTMLInputElement>(null)
  const dragStart = useRef<number | null>(null)
  const loadingVersion = useRef(0)
  const mutating = useRef(false)
  const [overview, setOverview] = useState<AccessOverview>()
  const [view, setView] = useState<View>()
  const [subpage, setSubpage] = useState<Subpage>()
  const [expanded, setExpanded] = useState(false)
  const [selection, setSelection] = useState<Identity[]>([])
  const [role, setRole] = useState<Role>('viewer')
  const [inviting, setInviting] = useState('')
  const [admissionProvider, setAdmissionProvider] = useState('')
  const [invitedPerson, setInvitedPerson] = useState<Identity>()
  const [actionsFor, setActionsFor] = useState<string>()
  const [removing, setRemoving] = useState<string>()
  const [editingAudience, setEditingAudience] = useState(false)
  const [confirmPublication, setConfirmPublication] = useState<PublicationConfirmation>()
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copying, setCopying] = useState<{ url: string, label: string }>()
  const [requestRoles, setRequestRoles] = useState<Partial<Record<string, Role>>>({})
  const { session } = account
  const canvas = resourcePath.startsWith('/boards/')
  const resource = canvas ? 'canvas' : 'review'
  const resourceAccess = '/api' + resourcePath + '/access'
  const changeAccess: typeof updateAccess = (path, session, payload, method) => updateAccess(path, session, payload, method, resourceAccess)
  const requests = overview?.requests ?? []
  const tab = view ?? (requests.length ? 'requests' : 'people')
  const granted = new Set(overview?.people.filter(person => person.role).map(person => person.id))
  const selected = selection.filter(person => !granted.has(person.id))

  function handleError(error: unknown) {
    if (!(error instanceof HostedError)) return
    if (error.status === 401) account.onSessionEnded()
    else if (error.status === 403 || error.status === 404) onAccessChanged()
  }

  async function reload(signal?: AbortSignal) {
    const read = ++loadingVersion.current
    try {
      const next = await loadAccess(signal, resourceAccess)
      if (signal?.aborted || read !== loadingVersion.current) return
      setOverview(next)
      setView(previous => previous ?? (next.requests.length ? 'requests' : 'people'))
    } catch (error) {
      if (signal?.aborted || read !== loadingVersion.current) return
      handleError(error)
      setError('Could not load access. Try again.')
    }
  }

  const poll = useEffectEvent((signal: AbortSignal) => {
    if (!mutating.current) void reload(signal)
  })
  useEffect(() => {
    const controller = new AbortController()
    const check = () => poll(controller.signal)
    check()
    const timer = window.setInterval(check, 3500)
    window.addEventListener('focus', check)
    return () => {
      controller.abort()
      clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [])

  useLayoutEffect(() => {
    const panel = dialog.current
    if (!panel) return
    if (panel.open) panel.close()
    panel.showModal()
    heading.current?.focus({ preventScroll: true })
  }, [phone])
  useLayoutEffect(() => {
    if (subpage && (phone || subpage === 'invite')) heading.current?.focus({ preventScroll: true })
  }, [subpage, phone])
  useLayoutEffect(() => {
    if (copying) copyField.current?.focus()
  }, [copying])

  async function mutate(operation: () => Promise<void>, feedback: string, done?: () => void,
    failure?: (error: unknown) => string | undefined) {
    if (mutating.current) return
    mutating.current = true
    loadingVersion.current++
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await operation()
      setNotice(feedback)
      done?.()
      onAccessChanged()
      await reload()
    } catch (error) {
      handleError(error)
      setError(failure?.(error) ?? (canvas && error instanceof HostedError && error.status === 422 ? 'Manage access to each included artifact before sharing this canvas.' : 'Could not update access. Try again.'))
    } finally {
      mutating.current = false
      setBusy(false)
    }
  }

  function closeSubpage() {
    setSubpage(undefined)
    setExpanded(false)
    setSelection([])
    setInvitedPerson(undefined)
    setRole('viewer')
    requestAnimationFrame(() => (addButton.current ?? heading.current)?.focus({ preventScroll: true }))
  }

  function openInvite(email = '', person?: Identity) {
    setInviting(email)
    setInvitedPerson(person)
    setAdmissionProvider('')
    setSubpage('invite')
    setView('people')
    setNotice('')
    setCopying(undefined)
  }

  function updateMember(person: Member, newRole: Role | null, manageAccess = person.manage_access) {
    const path = '/grants/' + encodeURIComponent(person.id)
    const action = newRole ? 'Access updated.' : inheritedRole(person) ? 'Direct access removed.' : 'Access removed.'
    void mutate(() => changeAccess(path, session, { role: newRole, manage_access: manageAccess }), action, () => {
      setRemoving(undefined)
      if (!newRole) {
        setActionsFor(undefined)
        heading.current?.focus({ preventScroll: true })
      }
    })
  }

  function decide(id: string, decision: 'approve' | 'decline', selectedRole: Role) {
    const path = '/requests/' + encodeURIComponent(id)
    void mutate(() => changeAccess(path, session, { decision, role: selectedRole }),
      decision === 'approve' ? 'Request approved.' : 'Request declined.', () => {
        if (requests.length === 1 && decision === 'approve') setView('people')
        heading.current?.focus({ preventScroll: true })
      })
  }

  async function copyLink(url: string, label: string, alwaysShow = false) {
    if (alwaysShow) setCopying({ url, label })
    try {
      await navigator.clipboard.writeText(url)
      setNotice('Link copied.')
    } catch {
      setCopying({ url, label })
      setNotice('Select and copy the link.')
    }
  }

  function publish(confirmation: PublicationConfirmation) {
    const publishing = confirmation.action === 'publish'
    void mutate(
      () => publishing
        ? changeAccess('/publication', session, { revision: confirmation.revision, title: confirmation.title })
        : changeAccess('/publication', session, undefined, 'DELETE'),
      publishing ? 'Revision published.' : 'Public link withdrawn.',
      () => {
        setConfirmPublication(undefined)
        setCopying(undefined)
      }, error => {
        if (!publishing || !(error instanceof HostedError) || error.status !== 409) return
        setConfirmPublication(undefined)
        onAccessChanged()
        return 'The review changed. Review the latest revision before publishing it.'
      },
    )
  }

  const audience = overview?.audience
  const AudienceIcon = audience === 'organization' ? UsersRound : LockKeyhole
  return <dialog ref={dialog} className={subpage ? 'access-panel access-picker inbox-drawer' : 'access-panel'}
    data-size={expanded ? 'expanded' : 'medium'} aria-labelledby="manage-access-heading"
    data-review-occluder data-reveal-boundary
    onCancel={event => { event.preventDefault(); onClose() }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.stopPropagation()
      event.preventDefault()
      onClose()
    }}
    onClick={event => {
      if (event.target !== event.currentTarget) return
      const box = event.currentTarget.getBoundingClientRect()
      if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom) onClose()
    }}>
    {subpage && phone && <div aria-hidden="true" className="grid h-5 shrink-0 touch-none cursor-ns-resize place-items-center"
      onPointerDown={event => {
        event.currentTarget.setPointerCapture(event.pointerId)
        dragStart.current = event.clientY
      }}
      onPointerUp={event => {
        if (dragStart.current === null) return
        const delta = event.clientY - dragStart.current
        dragStart.current = null
        if (Math.abs(delta) >= 28) setExpanded(delta < 0)
      }}
      onPointerCancel={() => { dragStart.current = null }}>
      <span className="h-1 w-[34px] rounded-control bg-border" />
    </div>}
    <header className="access-panel-head">
      {subpage && <IconButton icon="left" label="Back to people" className="access-back-button" onClick={closeSubpage} />}
      <div>
        <h2 ref={heading} tabIndex={-1} id="manage-access-heading" className="inbox-heading">
          {subpage === 'add' ? 'Add people' : subpage === 'invite' ? 'Invite someone' : 'Manage access'}
        </h2>
        {!subpage && <p>{title}</p>}
      </div>
      {subpage && phone && <IconButton icon={expanded ? 'minimize' : 'maximize'}
        label={expanded ? 'Show less of this panel' : subpage === 'add' ? 'Expand Add people' : 'Expand invitation'}
        onClick={() => setExpanded(!expanded)} />}
      <IconButton icon="close" label="Close access panel" onClick={onClose} />
    </header>
    {!subpage && overview && <PanelFilters<View> label="Access lists" current={tab} onChange={setView} className="mx-4"
      options={[
        { value: 'people', label: 'People', count: overview.people.length },
        { value: 'requests', label: 'Requests', count: requests.length },
      ]} />}
    <div className="access-panel-body">
      {!overview && <p role="status">{error || 'Loading access…'}</p>}
      {subpage === 'add' && <AddPeople resourceAccess={resourceAccess} canvas={canvas} phone={phone} granted={granted} selected={selected} setSelected={setSelection}
        role={role} setRole={setRole} canChange={!busy} onError={handleError} onInvite={openInvite}
        onGrant={() => void mutate(() => changeAccess('/grants', session, {
          people: selected.map(person => person.id), role, manage_access: false,
        }), selected.length === 1 ? 'Access granted to 1 person.' : `Access granted to ${selected.length} people.`, closeSubpage)} />}
      {subpage === 'invite' && <form id="access-invite-form" className="access-edit" onSubmit={event => {
        event.preventDefault()
        if (busy) return
        const email = inviting.trim()
        void mutate(async () => {
          const invitee = invitedPerson ? { email, user_id: invitedPerson.id } : { email }
          const url = admissionProvider
            ? await createReviewAdmission(session, email, admissionProvider, role, resourcePath)
            : await createInvitation(session, invitee, role, resourcePath)
          closeSubpage()
          void copyLink(url, 'Invitation link', true)
        }, 'Invitation created.')
      }}>
        {invitedPerson ? <Person person={invitedPerson} /> : <label htmlFor="invite-email">
          Email
          <input id="invite-email" className="review-field" type="email" required autoComplete="email" value={inviting}
            onChange={event => setInviting(event.target.value)} />
        </label>}
        <label htmlFor="invite-role">Role</label>
        <RoleSelect id="invite-role" label="Invitation role" role={role} onRole={setRole} disabled={busy} />
        {!canvas && !invitedPerson && session.user.instance_admin && !!session.providers?.length && <label htmlFor="review-admission-provider">
          Scena sign-in access
          <select id="review-admission-provider" className="review-field" value={admissionProvider} onChange={event => setAdmissionProvider(event.target.value)}>
            <option value="">Review invitation only</option>
            {session.providers.map(provider => <option key={provider.id} value={provider.id}>Include sign-in via {provider.label}</option>)}
          </select>
        </label>}
        <p className="access-role-detail">{admissionProvider ? 'The recipient can sign in and open this review after accepting the one-time invitation.' : 'Share the invitation link with the named recipient. New accounts need an administrator invitation to sign in.'}</p>
      </form>}
      {!subpage && overview && tab === 'people' && <>
        {canvas && <p className="access-role-detail">People with canvas access can open its current and future artifacts. Commenters and editors can also comment on them.</p>}
        {overview.needs_artifact_approval && <div className="access-sharing">
          <p className="access-role-detail">Some older placements need approval before people with canvas access can open them.</p>
          <ReviewButton disabled={busy} onClick={() => void mutate(
            () => changeAccess('/artifacts', session), 'Artifact sharing enabled.',
          )}>Enable artifact sharing</ReviewButton>
        </div>}
        <div className="access-scope">
          <AudienceIcon aria-hidden="true" size={18} strokeWidth={1.55} />
          <div><strong>{audience === 'organization' ? 'Organization' : 'Specific people'}</strong>
            <span>{audience === 'organization'
              ? `Members have ${roleLabels[overview.organization_role].toLowerCase()} access.`
              : 'Only approved people can open this link.'}</span></div>
          <ReviewButton className="ml-auto shrink-0" aria-expanded={editingAudience}
            onClick={() => setEditingAudience(!editingAudience)}>Change</ReviewButton>
        </div>
        {editingAudience && <AudienceForm resource={resource} overview={overview} busy={busy} onCancel={() => setEditingAudience(false)}
          onSave={(audience, organization_role) => void mutate(
            () => changeAccess('/audience', session, { audience, organization_role }), 'Audience updated.',
            () => setEditingAudience(false),
          )} />}
        <ul className="access-people">
          {overview.people.map(person => <li key={person.id} className="access-grant">
            <Person person={person} />
            <div className="access-grant-controls">
              {person.role ? <div>
                {inheritedRole(person) && <span className="access-role-detail">Direct access</span>}
                <RoleSelect label={`Role for ${person.name}`} role={person.role} compact disabled={busy}
                  onRole={next => updateMember(person, next)} />
              </div> : <span className="access-role-detail">
                {inheritedRole(person) && roleLabels[inheritedRole(person)!]}
              </span>}
              <IconButton icon="more" label={`Access actions for ${person.name}`}
                aria-expanded={actionsFor === person.id} onClick={() => {
                  setActionsFor(actionsFor === person.id ? undefined : person.id)
                  setRemoving(undefined)
                }} />
            </div>
            {(person.manage_access || inheritedRole(person)) && <p className="access-grant-details">
              {inheritedRole(person) && `Effective: ${roleLabels[effectiveRole(person)]} · `}
              {person.manage_access ? 'Manage access' : ''}{person.manage_access && person.inherited_role ? ' · ' : ''}
              {person.inherited_role ? `Organization ${roleLabels[person.inherited_role].toLowerCase()}` : ''}
              {person.canvas_sources?.map((source, i) => <span key={i}>
                {(i > 0 || person.manage_access || person.inherited_role) ? ' · ' : ''}{source.title ?? 'Canvas'} {roleLabels[source.role].toLowerCase()}
              </span>)}
            </p>}
            {actionsFor === person.id && <div role="group" aria-label={`Access actions for ${person.name}`} className="access-remove">
              {removing === person.id ? <>
                <p>{inheritedRole(person)
                  ? `Remove direct access for ${person.name}? They will keep ${roleLabels[inheritedRole(person)!].toLowerCase()} access through their inherited permissions.`
                  : `Remove access for ${person.name}? They will lose access to this ${resource}.`}</p>
                <div className="access-actions">
                  <ReviewButton onClick={() => setRemoving(undefined)}>Cancel</ReviewButton>
                  <ReviewButton primary disabled={busy} onClick={() => updateMember(person, null, false)}>
                    {inheritedRole(person) ? 'Remove direct access' : 'Remove access'}
                  </ReviewButton>
                </div>
              </> : <>
                <label className="access-manage-check">
                  <input type="checkbox" checked={person.manage_access} disabled={busy}
                    onChange={event => updateMember(person, person.role ?? inheritedRole(person) ?? 'viewer', event.target.checked)} />
                  Manage access
                </label>
                <div className="access-actions">
                  {person.email && <ReviewButton onClick={() => openInvite(person.email ?? '', person)}>Create invitation</ReviewButton>}
                  {person.role ? <ReviewButton onClick={() => setRemoving(person.id)}>Remove access</ReviewButton> :
                    <ReviewButton onClick={() => updateMember(person, inheritedRole(person) ?? 'viewer')}>Grant direct access</ReviewButton>}
                </div>
              </>}
            </div>}
          </li>)}
        </ul>
        <div className="access-people-actions">
          <ReviewButton primary ref={addButton} className="access-add-button" onClick={() => {
            setSubpage('add')
            setNotice('')
            setError('')
            setCopying(undefined)
          }}><UserRoundPlus aria-hidden="true" size={17} strokeWidth={1.55} /> Add people</ReviewButton>
          <ReviewButton className="access-add-button" onClick={() => openInvite()}>
            <MailPlus aria-hidden="true" size={17} strokeWidth={1.55} /> Invite someone
          </ReviewButton>
        </div>
        {!!overview.invitations.length && <section className="access-sharing">
          <h3>Invitations</h3>
          <ul className="access-people">
            {overview.invitations.map(invitation => <li key={invitation.id} className="access-grant">
              <div className="access-person-text"><strong>{invitation.email}</strong><span>{roleLabels[invitation.role]}</span></div>
              <ReviewButton disabled={busy} onClick={() => void mutate(
                () => changeAccess('/invitations/' + encodeURIComponent(invitation.id), session, { action: 'revoke' }),
                'Invitation revoked.',
              )}>Revoke</ReviewButton>
            </li>)}
          </ul>
        </section>}
        {overview.can_publish_publicly && <section className="access-sharing">
          <h3>Public link</h3>
          <p className="access-role-detail">{overview.publication
            ? `Published revision ${overview.publication.revision.slice(0, 8)}`
            : 'Share one approved revision with anyone who has the link.'}</p>
          {confirmPublication ? <>
            {confirmPublication.action === 'publish' ? <>
              <p>Anyone with the public link can open this revision.</p>
              <p className="break-words"><strong>{confirmPublication.title}</strong> · Revision {confirmPublication.revision}</p>
            </> : <p>The public link will stop opening this revision.</p>}
            <div className="access-actions">
              <ReviewButton onClick={() => setConfirmPublication(undefined)}>Cancel</ReviewButton>
              <ReviewButton primary disabled={busy} onClick={() => publish(confirmPublication)}>
                {confirmPublication.action === 'publish' ? 'Publish revision' : 'Withdraw public link'}
              </ReviewButton>
            </div>
          </> : <div className="access-actions">
            {overview.publication && <ReviewButton onClick={() => {
              if (overview.publication) void copyLink(overview.publication.url, 'Public link')
            }}>Copy public link</ReviewButton>}
            {(overview.publication?.revision !== revision || overview.publication?.title !== title) &&
              <ReviewButton onClick={() => setConfirmPublication({ action: 'publish', revision, title })}>
                Publish current revision
              </ReviewButton>}
            {overview.publication && <ReviewButton onClick={() => setConfirmPublication({ action: 'withdraw' })}>Withdraw</ReviewButton>}
          </div>}
        </section>}
      </>}
      {!subpage && overview && tab === 'requests' && (requests.length ? <ul className="access-requests">
        {requests.map(request => {
          const role = requestRoles[request.id] ?? request.invited_role ?? 'commenter'
          return <li key={request.id}>
            <Person person={request.person} />
            {request.message && <p className="access-note">{request.message}</p>}
            <div className="access-request-approval">
              <RoleSelect label={`Role for ${request.person.name}`} role={role} disabled={busy}
                onRole={role => setRequestRoles(previous => ({ ...previous, [request.id]: role }))} />
              <span className="access-role-detail">{(canvas ? canvasRoleDescriptions : roleDescriptions)[role]}</span>
            </div>
            <div className="access-actions">
              <ReviewButton disabled={busy} onClick={() => decide(request.id, 'decline', role)}>Decline</ReviewButton>
              <ReviewButton primary disabled={busy} onClick={() => decide(request.id, 'approve', role)}>Approve</ReviewButton>
            </div>
          </li>
        })}
      </ul> : <div className="access-empty">
        <Check aria-hidden="true" size={22} strokeWidth={1.55} />
        <h3>No pending requests</h3>
        <p>New requests for this {resource} appear here.</p>
      </div>)}
    </div>
    <footer className="access-panel-foot">
      <span role={error ? 'alert' : 'status'}>{error || notice || (subpage === 'add' ? `${selected.length} selected` : '')}</span>
      {subpage ? <div className="access-actions">
        <ReviewButton onClick={closeSubpage}>Cancel</ReviewButton>
        <ReviewButton primary type="submit" form={subpage === 'add' ? 'access-add-form' : 'access-invite-form'}
          disabled={busy || (subpage === 'add' ? !selected.length : !invitedPerson && !inviting.trim())}>
          {subpage === 'add' ? 'Grant access' : 'Create invitation'}
        </ReviewButton>
      </div> : <ReviewButton className="access-copy" onClick={() => void copyLink(
        new URL(resourcePath, location.origin).href, canvas ? 'Canvas link' : 'Review link',
      )}><Link2 aria-hidden="true" size={16} strokeWidth={1.55} /> Copy link</ReviewButton>}
      {copying && !subpage && <input ref={copyField} className="review-field" aria-label={copying.label}
        readOnly value={copying.url} onFocus={event => event.currentTarget.select()} />}
    </footer>
  </dialog>
}

function AudienceForm({ resource, overview, busy, onCancel, onSave }: {
  resource: string, overview: AccessOverview, busy: boolean, onCancel: () => void,
  onSave: (audience: AccessOverview['audience'], role: AccessOverview['organization_role']) => void,
}) {
  const [audience, setAudience] = useState(overview.audience)
  const [role, setRole] = useState(overview.organization_role)
  return <form className="access-edit" onSubmit={event => { event.preventDefault(); onSave(audience, role) }}>
    <fieldset className="access-audience-options" disabled={busy}>
      <legend className="sr-only">{resource === 'canvas' ? 'Canvas audience' : 'Review audience'}</legend>
      <label><input type="radio" name="audience" checked={audience === 'specific'}
        onChange={() => setAudience('specific')} /> Specific people</label>
      <label><input type="radio" name="audience" checked={audience === 'organization'}
        onChange={() => setAudience('organization')} /> Organization</label>
    </fieldset>
    {audience === 'organization' && <RoleSelect role={role} label="Default organization role" organization disabled={busy}
      onRole={next => { if (next !== 'editor') setRole(next) }} />}
    <div className="access-actions">
      <ReviewButton onClick={onCancel}>Cancel</ReviewButton>
      <ReviewButton primary type="submit" disabled={busy || (audience === overview.audience && role === overview.organization_role)}>
        Save audience
      </ReviewButton>
    </div>
  </form>
}

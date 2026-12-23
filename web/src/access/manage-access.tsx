import { Link2, UserRoundPlus } from 'lucide-react'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { fieldClass, IconButton, ReviewButton, ReviewSelect } from '../ui/review-controls'
import { duplicateIdentities, Person, personName } from './access-person'
import { AudienceMenu, RoleMenu, RoleSelect, roleDescriptions, canvasRoleDescriptions } from './access-controls'
import { AccessGrant } from './access-grant'
import { AddPeople } from './add-people'
import { changeAccess as updateAccess, createInvitation, createReviewAdmission, HostedError, loadAccess, roleLabels } from './hosted-api'
import type { AccessOverview, Member, Person as Identity, Role } from './hosted-api'
import type { HostedAccount } from './hosted-app'

type Subpage = 'add' | 'invite' | 'both'
type PublicationConfirmation = { action: 'publish', revision: string, title: string } | { action: 'withdraw' }
export function ManageAccess({ account, resourcePath = location.pathname, title, revision = '', phone, onAccessChanged, onClose }: {
  account: Pick<HostedAccount, 'session' | 'onSessionEnded'>, resourcePath?: string, title: string, revision?: string, phone: boolean, onAccessChanged: () => void, onClose: () => void,
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const copyField = useRef<HTMLInputElement>(null)
  const dragStart = useRef<number | null>(null)
  const loadingVersion = useRef(0)
  const mutating = useRef(false)
  const [overview, setOverview] = useState<AccessOverview>()
  const [subpage, setSubpage] = useState<Subpage>()
  const [expanded, setExpanded] = useState(false)
  const [selection, setSelection] = useState<Identity[]>([])
  const [role, setRole] = useState<Role>('viewer')
  const [inviting, setInviting] = useState('')
  const [admissionProvider, setAdmissionProvider] = useState('')
  const [invitedPerson, setInvitedPerson] = useState<Identity>()
  const [removing, setRemoving] = useState<string>()
  const [showInherited, setShowInherited] = useState(false)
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
  const people = overview?.people ?? []
  const direct = people.filter(person => person.role)
  const inherited = people.filter(person => !person.role)
  const applicants = requests.map(request => request.person)
  const known = [...people, ...applicants]
  const duplicates = duplicateIdentities(known)
  const unavailable = new Set([...direct, ...applicants].map(person => person.id))
  const providers = !canvas && session.user.instance_admin ? session.providers ?? [] : []
  const selected = selection.filter(person => !unavailable.has(person.id))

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
      setRemoving(id => id && next.people.some(person => person.id === id && person.role) ? id : undefined)
      setRequestRoles(current => {
        const roles = Object.entries(current)
        return roles.length ? Object.fromEntries(roles.filter(([id]) => next.requests.some(request => request.id === id))) : current
      })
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
    body.current?.scrollTo(0, 0)
    if (subpage && (phone || subpage !== 'add')) heading.current?.focus({ preventScroll: true })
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
    setError('')
    setSelection([])
    setInvitedPerson(undefined)
    setRole('viewer')
    requestAnimationFrame(() => (copyField.current ?? addButton.current ?? heading.current)?.focus({ preventScroll: true }))
  }

  function clearActions() {
    setNotice('')
    setError('')
    setRemoving(undefined)
    setConfirmPublication(undefined)
  }

  const controls = { dialog, busy, onOpen: clearActions }

  function openAdd(page: Subpage, email = '', person?: Identity) {
    clearActions()
    setInviting(email)
    setInvitedPerson(person)
    setAdmissionProvider(page === 'both' ? providers[0]?.id ?? '' : '')
    setSubpage(page)
    setCopying(undefined)
  }

  function updateMember(person: Member, role: Role | null, manage_access: boolean, feedback: string) {
    const path = '/grants/' + encodeURIComponent(person.id)
    void mutate(() => changeAccess(path, session, { role, manage_access }), feedback, () => {
      setRemoving(undefined)
      if (!role || !person.role) addButton.current?.focus({ preventScroll: true })
    })
  }

  function decide(id: string, decision: 'approve' | 'decline', selectedRole: Role) {
    const path = '/requests/' + encodeURIComponent(id)
    void mutate(() => changeAccess(path, session, { decision, role: selectedRole }),
      decision === 'approve' ? 'Request approved.' : 'Request declined.',
      () => addButton.current?.focus({ preventScroll: true }))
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

  function dismiss() {
    if (removing) {
      setRemoving(undefined)
      body.current?.querySelector<HTMLButtonElement>('.access-grant:has(.access-remove) button')?.focus()
    } else if (confirmPublication) setConfirmPublication(undefined)
    else if (subpage) closeSubpage()
    else onClose()
  }

  function grant(person: Member) {
    if (!overview) return null
    return <AccessGrant key={person.id} person={person} identify={duplicates.has(person.id)} self={person.id === session.user.id}
      organization={overview.organization_name} resource={resource} controls={controls}
      removing={removing === person.id} onRemove={setRemoving} onUpdate={updateMember}
      onInvite={(email, person) => openAdd('invite', email, person)} />
  }

  return <dialog ref={dialog} className={subpage ? 'access-panel access-picker inbox-drawer' : 'access-panel'}
    data-size={expanded ? 'expanded' : 'medium'} aria-labelledby="manage-access-heading"
    data-review-occluder data-reveal-boundary
    onCancel={event => { event.preventDefault(); dismiss() }}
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
        <h2 ref={heading} tabIndex={-1} id="manage-access-heading" className="review-heading m-0 outline-none">
          {subpage ? 'Add people' : 'Manage access'}
        </h2>
        <p>{title}{overview && <> · {overview.organization_name}</>}</p>
      </div>
      {subpage && phone && <IconButton icon={expanded ? 'minimize' : 'maximize'}
        label={expanded ? 'Show less of this panel' : subpage === 'add' ? 'Expand Add people' : 'Expand invitation'}
        onClick={() => setExpanded(!expanded)} />}
      <IconButton icon="close" label="Close access panel" onClick={onClose} />
    </header>
    <div ref={body} className="access-panel-body">
      {!overview && <p role="status">{error || 'Loading access…'}</p>}
      {subpage && !invitedPerson && <label className="access-method">Grant access through
        <ReviewSelect disabled={busy} value={subpage} onChange={event => {
          const value = event.target.value
          if (value === 'add' || value === 'invite' || value === 'both') openAdd(value, inviting)
        }}>
          <option value="add">Existing account</option>
          <option value="invite">Email invitation</option>
          {!!providers.length && <option value="both">Sign-in and review invitation</option>}
        </ReviewSelect>
      </label>}
      {subpage === 'add' && <AddPeople resourceAccess={resourceAccess} canvas={canvas} phone={phone} known={known}
        unavailable={unavailable} selected={selected} setSelected={setSelection}
        role={role} setRole={setRole} canChange={!busy} onError={handleError} onInvite={email => openAdd('invite', email)}
        onGrant={() => void mutate(() => changeAccess('/grants', session, {
          people: selected.map(person => person.id), role, manage_access: false,
        }), selected.length === 1 ? 'Access granted to 1 person.' : `Access granted to ${selected.length} people.`, closeSubpage)} />}
      {subpage && subpage !== 'add' && <form id="access-invite-form" className="access-edit" onSubmit={event => {
        event.preventDefault()
        if (busy || (subpage === 'both' && !admissionProvider)) return
        const email = inviting.trim()
        void mutate(async () => {
          const invitee = invitedPerson ? { email, user_id: invitedPerson.id } : { email }
          const url = subpage === 'both'
            ? await createReviewAdmission(session, email, admissionProvider, role, resourcePath)
            : await createInvitation(session, invitee, role, resourcePath)
          closeSubpage()
          void copyLink(url, 'Invitation link', true)
        }, 'Invitation created.')
      }}>
        {invitedPerson ? <Person person={invitedPerson} identify={duplicates.has(invitedPerson.id)} /> : <label htmlFor="invite-email">
          Email
          <input id="invite-email" className={fieldClass} type="email" required autoComplete="email" value={inviting}
            onChange={event => setInviting(event.target.value)} />
        </label>}
        {subpage === 'both' && <label>Sign-in provider
          <ReviewSelect disabled={busy} value={admissionProvider} onChange={event => setAdmissionProvider(event.target.value)}>
            {providers.map(provider => <option key={provider.id} value={provider.id}>{provider.label}</option>)}
          </ReviewSelect>
        </label>}
        <p className="access-role-detail">{subpage === 'both'
          ? 'This invitation grants sign-in and review access. It grants no organization membership. Google Workspace rules can still add the recipient to an organization.'
          : invitedPerson ? `Accepting grants this account access to the ${resource}.`
            : `The recipient must be able to sign in. A ${resource} manager must then approve the request.`}</p>
        <div className="access-batch-role">
          <label htmlFor="invite-role">{canvas ? 'Canvas' : 'Review'} role</label>
          <RoleSelect id="invite-role" label="Invitation role" role={role} onRole={setRole} disabled={busy} />
          <span className="access-role-detail">{(canvas ? canvasRoleDescriptions : roleDescriptions)[role]}</span>
        </div>
      </form>}
      {!subpage && overview && <>
        {canvas && <p className="access-role-detail">People with canvas access can open its current and future artifacts. Commenters and editors can also comment on them.</p>}
        {overview.needs_artifact_approval && <div className="access-sharing">
          <p className="access-role-detail">Some older placements need approval before people with canvas access can open them.</p>
          <ReviewButton disabled={busy} onClick={() => void mutate(
            () => changeAccess('/artifacts', session), 'Artifact sharing enabled.',
          )}>Enable artifact sharing</ReviewButton>
        </div>}
        <AudienceMenu overview={overview} resource={resource} controls={controls}
          onSave={(audience, organization_role) => void mutate(
            () => changeAccess('/audience', session, { audience, organization_role }), 'Audience updated.',
          )} />
        <div className="flex items-center justify-between gap-2">
          <h3>Direct access</h3>
          <ReviewButton ref={addButton} className="access-add-button" focusableWhenDisabled disabled={busy} onClick={() => openAdd('add')}>
            <UserRoundPlus aria-hidden size={16} />Add people
          </ReviewButton>
        </div>
        <ul className="access-people">{direct.map(grant)}</ul>
        <h3 className="access-request-heading">Access requests <span>{requests.length}</span></h3>
        {requests.length ? <ul className="access-people">
          {requests.map(request => {
            const identify = duplicates.has(request.person.id)
            const name = personName(request.person, identify)
            const role = requestRoles[request.id] ?? request.invited_role ?? 'commenter'
            return <li key={request.id} className="access-grant">
              <Person person={request.person} identify={identify} />
              <RoleMenu controls={controls} name={name}
                role={role} onRole={next => {
                  setRequestRoles(previous => ({ ...previous, [request.id]: next }))
                  setNotice(`Approve to grant ${roleLabels[next]} access.`)
                }} />
              {request.message && <p className="access-note">{request.message}</p>}
              <div className="access-actions col-span-full">
                <ReviewButton disabled={busy} aria-label={`Decline request from ${name}`}
                  onClick={() => decide(request.id, 'decline', role)}>Decline</ReviewButton>
                <ReviewButton primary disabled={busy} aria-label={`Approve request from ${name}`}
                  onClick={() => decide(request.id, 'approve', role)}>Approve</ReviewButton>
              </div>
            </li>
          })}
        </ul> : <span className="access-role-detail">No pending requests.</span>}
        {!!inherited.length && <details className="access-sharing" open={showInherited} onToggle={event => setShowInherited(event.currentTarget.open)}>
          <summary>Inherited access ({inherited.length})</summary>
          {showInherited && <ul className="access-people">{inherited.map(grant)}</ul>}
        </details>}
        {!!overview.invitations.length && <section className="access-sharing">
          <h3>{canvas ? 'Canvas' : 'Review'} invitations</h3>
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
    </div>
    <footer className="access-panel-foot">
      <span role={error ? 'alert' : 'status'}>{error || notice || (subpage === 'add' ? `${selected.length} selected`
        : subpage || !overview ? '' : requests.length ? 'Only approval grants access.' : 'Changes apply immediately.')}</span>
      {subpage ? <div className="access-actions">
        <ReviewButton onClick={closeSubpage}>Cancel</ReviewButton>
        <ReviewButton primary type="submit" form={subpage === 'add' ? 'access-add-form' : 'access-invite-form'}
          disabled={busy || (subpage === 'add' ? !selected.length : !invitedPerson && !inviting.trim())}>
          {subpage === 'add' ? 'Grant access' : 'Create invitation'}
        </ReviewButton>
      </div> : <div className="access-actions">
        <ReviewButton className="access-copy" onClick={() => void copyLink(
          new URL(resourcePath, location.origin).href, canvas ? 'Canvas link' : 'Review link',
        )}><Link2 aria-hidden size={16} />Copy link</ReviewButton>
        <ReviewButton primary={!requests.length} onClick={onClose}>Done</ReviewButton>
      </div>}
      {copying && !subpage && <input ref={copyField} className={fieldClass} aria-label={copying.label}
        readOnly value={copying.url} onFocus={event => event.currentTarget.select()} />}
    </footer>
  </dialog>
}

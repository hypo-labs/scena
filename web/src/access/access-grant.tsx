import { Menu } from '@base-ui/react/menu'
import { Check, MailPlus, UserMinus } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { menuItem } from '../ui/menu'
import { ReviewButton } from '../ui/review-controls'
import { RoleMenu, type MenuControls } from './access-controls'
import { Person, personName } from './access-person'
import { roleLabels, type Member, type Role } from './hosted-api'

function inheritedAccess(person: Member, organization: string) {
  const sources = (person.canvas_sources ?? []).map(({ role, title }) => ({
    role, name: title ? `the canvas “${title}”` : 'a shared canvas',
  }))
  if (person.inherited_role) sources.unshift({ role: person.inherited_role, name: organization })
  if (!sources.length) return
  const role = sources.some(source => source.role === 'commenter') ? 'commenter' : 'viewer'
  const details = sources.sort((a, b) => Number(b.role === role) - Number(a.role === role))
    .map(source => `${roleLabels[source.role]} through ${source.name}`).join(' · ')
  const through = sources.filter(source => source.role === role).map(source => source.name).join(' and ')
  return { role, details, through } as const
}

export function AccessGrant({ person, identify, self, organization, resource, controls, removing, onRemove, onUpdate, onInvite }: {
  person: Member, identify: boolean, self: boolean, organization: string, resource: string, controls: MenuControls,
  removing: boolean, onRemove: (id?: string) => void,
  onUpdate: (person: Member, role: Role | null, manage: boolean, feedback: string) => void,
  onInvite: (email: string, person: Member) => void,
}) {
  const cancel = useRef<HTMLButtonElement>(null)
  const row = useRef<HTMLLIElement>(null)
  const { email } = person
  const name = personName(person, identify)
  const inherited = inheritedAccess(person, organization)
  const action = inherited ? 'Remove direct access' : 'Remove access'
  const remaining = inherited ? `${roleLabels[inherited.role]} access through ${inherited.through}` : undefined
  const stronger = person.role === 'viewer' && inherited?.role === 'commenter'
  const details = [
    person.manage_access && 'Can manage access',
    inherited && (stronger ? 'Effective access · ' : '') + inherited.details,
  ].filter(Boolean).join(' · ')

  useLayoutEffect(() => {
    if (!removing) return
    const frame = requestAnimationFrame(() => {
      cancel.current?.focus({ preventScroll: true })
      cancel.current?.closest('[role="group"]')?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [removing])

  return <li ref={row} className="access-grant">
    <Person person={person} identify={identify} />
    <RoleMenu controls={controls} role={person.role} name={name}
      onRole={role => onUpdate(person, role, person.manage_access, 'Role updated.')}>
      {(person.role || email) && <Menu.Separator className="mx-1.5 my-1 h-px bg-border" />}
      {person.role && <Menu.CheckboxItem className={menuItem + ' gap-2'} checked={person.manage_access} closeOnClick
        onCheckedChange={checked => onUpdate(person, person.role, checked, 'Access updated.')}>
        Manage access
        <Menu.CheckboxItemIndicator className="ml-auto"><Check aria-hidden size={16} /></Menu.CheckboxItemIndicator>
      </Menu.CheckboxItem>}
      {email && <Menu.Item className={menuItem + ' gap-2'} onClick={() => onInvite(email, person)}>
        <MailPlus aria-hidden size={16} />Create invitation
      </Menu.Item>}
      {person.role && <>
        <Menu.Separator className="mx-1.5 my-1 h-px bg-border" />
        <Menu.Item className={menuItem + ' gap-2 access-danger'} onClick={() => onRemove(person.id)}>
          <UserMinus aria-hidden size={16} />{action}
        </Menu.Item>
      </>}
    </RoleMenu>
    {(self || details) && <p className="access-grant-details">{[self && 'You', details].filter(Boolean).join(' · ')}</p>}
    {removing && person.role && <div role="group" aria-label={action} className="access-remove">
      <p>{action} for {name}? {remaining ? `They’ll keep ${remaining}.` : `They’ll lose access to this ${resource}.`}
        {person.manage_access && ' They’ll also lose permission to manage access.'}</p>
      <div className="access-actions">
        <ReviewButton ref={cancel} disabled={controls.busy} onClick={() => {
          onRemove()
          row.current?.querySelector('button')?.focus()
        }}>Cancel</ReviewButton>
        <ReviewButton primary disabled={controls.busy}
          onClick={() => onUpdate(person, null, false, remaining ? `${name} keeps ${remaining}.` : 'Access removed.')}>
          {action}
        </ReviewButton>
      </div>
    </div>}
  </li>
}

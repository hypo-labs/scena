import { Menu } from '@base-ui/react/menu'
import { Building2, Check, ChevronDown, LockKeyhole } from 'lucide-react'
import type { ReactNode, RefObject } from 'react'
import { menuItem, menuPopup } from '../ui/menu'
import { buttonClass } from '../ui/review-controls'
import { roleLabels, validRole } from './hosted-api'
import type { AccessOverview, OrganizationRole, Role } from './hosted-api'

export const roleDescriptions: Record<Role, string> = {
  viewer: 'Open the review and read its threads.',
  commenter: 'View the review, add comments, and reply.',
  editor: 'Comment, manage threads, and publish internal revisions.',
}

export const canvasRoleDescriptions: Record<Role, string> = {
  viewer: 'Open the canvas and its artifacts.',
  commenter: 'View and comment on the canvas and its artifacts.',
  editor: 'Edit the canvas and comment on its artifacts.',
}

const roles: Role[] = ['viewer', 'commenter', 'editor']

export function RoleSelect({ id, label, role, onRole, disabled }:
  { id: string, label: string, role: Role, onRole: (role: Role) => void, disabled?: boolean }) {
  return <span className="access-role-control">
    <select id={id} aria-label={label} className="review-field" value={role} disabled={disabled}
      onChange={event => { if (validRole(event.target.value)) onRole(event.target.value) }}>
      {roles.map(value => <option key={value} value={value}>{roleLabels[value]}</option>)}
    </select>
    <ChevronDown aria-hidden="true" size={15} strokeWidth={1.55} />
  </span>
}

export type MenuControls = {
  dialog: RefObject<HTMLDialogElement | null>
  busy: boolean
  onOpen: () => void
}

function AccessMenu({ controls, label, trigger, children }: {
  controls: MenuControls, label: string, trigger: string, children: ReactNode,
}) {
  return <Menu.Root onOpenChange={(open, event) => {
    if (!open) return
    // Keep the trigger focusable when the menu closes during a save.
    if (controls.busy) event.cancel()
    else controls.onOpen()
  }}>
    <Menu.Trigger className={buttonClass + ' access-trigger'} aria-label={label} aria-disabled={controls.busy}>
      {trigger}<ChevronDown aria-hidden size={15} />
    </Menu.Trigger>
    <Menu.Portal container={controls.dialog}>
      <Menu.Positioner data-ui side="bottom" align="end" sideOffset={4} className="z-20">
        <Menu.Popup className={menuPopup + ' access-options'}>{children}</Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  </Menu.Root>
}

function Option({ value, children }: { value: string, children: ReactNode }) {
  return <Menu.RadioItem value={value} closeOnClick className={menuItem}>
    {children}
    <Menu.RadioItemIndicator className="ml-auto"><Check aria-hidden size={16} /></Menu.RadioItemIndicator>
  </Menu.RadioItem>
}

export function RoleMenu({ controls, name, role, onRole, children }: {
  controls: MenuControls, name: string, role: Role | null, onRole: (role: Role) => void, children?: ReactNode,
}) {
  const trigger = role ? roleLabels[role] : 'Grant access'
  const label = children ? 'Direct access' : 'Role on approval'
  return <AccessMenu controls={controls} label={`${label} for ${name} · ${trigger}`} trigger={trigger}>
    <Menu.RadioGroup<Role | null> aria-label={label} value={role} onValueChange={next => { if (next) onRole(next) }}>
      {roles.map(value => <Option key={value} value={value}>{roleLabels[value]}</Option>)}
    </Menu.RadioGroup>
    {children}
  </AccessMenu>
}

export function AudienceMenu({ controls, overview, resource, onSave }: {
  controls: MenuControls, overview: AccessOverview, resource: string,
  onSave: (audience: AccessOverview['audience'], role: OrganizationRole) => void,
}) {
  const restricted = overview.audience === 'specific'
  const name = overview.organization_name
  const Icon = restricted ? LockKeyhole : Building2
  const permission = overview.organization_role === 'viewer' ? 'view' : 'comment on'
  return <div className="access-scope">
    <Icon aria-hidden size={19} />
    <div>
      <strong>{restricted ? 'Restricted' : name}</strong>
      <span>{restricted ? 'Only approved people have access.' : `${name} members can ${permission} this ${resource}.`}</span>
    </div>
    <AccessMenu controls={controls} label={`Change ${resource} audience`} trigger="Change">
      <Menu.RadioGroup<OrganizationRole | 'specific'> aria-label="Audience"
        value={restricted ? 'specific' : overview.organization_role}
        onValueChange={value => value === 'specific' ? onSave('specific', 'viewer') : onSave('organization', value)}>
        <Option value="specific">Restricted</Option>
        <Option value="viewer">{name} · Viewer</Option>
        <Option value="commenter">{name} · Commenter</Option>
      </Menu.RadioGroup>
      <div className="px-2.5 py-1 text-xs text-muted">Organization ID · {overview.organization_id}</div>
    </AccessMenu>
  </div>
}

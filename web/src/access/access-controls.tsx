import { ChevronDown } from 'lucide-react'
import { roleLabels, validRole } from './hosted-api'
import type { Role } from './hosted-api'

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

export function RoleSelect({ id, label, role, onRole, disabled, compact, organization }:
  { id?: string, label: string, role: Role, onRole: (role: Role) => void,
    disabled?: boolean, compact?: boolean, organization?: boolean }) {
  return <span className={'access-role-control' + (compact ? ' access-role-control-compact' : '')}>
    <select id={id} aria-label={label} className="review-field" value={role} disabled={disabled}
      onChange={event => { if (validRole(event.target.value)) onRole(event.target.value) }}>
      {roles.filter(value => !organization || value !== 'editor').map(value =>
        <option key={value} value={value}>{roleLabels[value]}</option>)}
    </select>
    <ChevronDown aria-hidden="true" size={15} strokeWidth={1.55} />
  </span>
}

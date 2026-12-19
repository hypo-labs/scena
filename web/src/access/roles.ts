import type { Role } from './hosted-api'

export function validRole(value: unknown): value is Role {
  return value === 'viewer' || value === 'commenter' || value === 'editor'
}

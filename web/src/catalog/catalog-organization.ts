import { isRecord } from '../preview/preview-protocol'

export type CatalogOrganization = { id: string, name: string }

export function validCatalogOrganization(value: unknown): value is CatalogOrganization | undefined {
  return value === undefined || isRecord(value) && typeof value.id === 'string' && typeof value.name === 'string'
}

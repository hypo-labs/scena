import { isRecord } from '../preview/preview-protocol'

export type BrandPair = { action: string, onAction: string, actionText: string, hover: string, pressed: string }
export type Brand = {
  name: string
  mark: string | null
  monogram: string
  monogramIcon: string
  light: BrandPair
  dark: BrandPair
}

const hexColor = /^#[0-9a-fA-F]{6}$/
function validPair(value: unknown): value is BrandPair {
  return isRecord(value) && ['action', 'onAction', 'actionText', 'hover', 'pressed'].every(key =>
    typeof value[key] === 'string' && hexColor.test(value[key]))
}

export function validBrand(value: unknown): value is Brand | undefined {
  return value === undefined || (isRecord(value) && typeof value.name === 'string' &&
    typeof value.monogram === 'string' && (value.mark === null ||
      typeof value.mark === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(value.mark)) &&
    typeof value.monogramIcon === 'string' && /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*$/.test(value.monogramIcon) &&
    validPair(value.light) && validPair(value.dark))
}

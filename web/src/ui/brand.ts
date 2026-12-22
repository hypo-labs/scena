import { createContext, useContext, useLayoutEffect } from 'react'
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

// Only the serving process supplies this inert metadata. Color rules arrive
// in a same-origin stylesheet, before the React tree mounts.
const metadata = document.querySelector<HTMLMetaElement>('meta[name="scena-brand"]')
export const instanceBrand: Brand | undefined = metadata ? JSON.parse(metadata.content) : undefined
export const brandName = instanceBrand?.name ?? 'Scena'
export const BrandContext = createContext(instanceBrand)
export function useBrand() { return useContext(BrandContext) }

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

// Only the outer resource owns these properties. Embedded reviews and
// presentation previews inherit its context and never install an override.
export function useResourceBrand(brand: Brand | undefined, theme: 'light' | 'dark') {
  const pair = brand?.[theme]
  const { action, onAction, actionText, hover, pressed } = pair ?? {}
  useLayoutEffect(() => {
    if (!action || !onAction || !actionText || !hover || !pressed) return
    const root = document.documentElement
    const previous = root.hasAttribute('data-brand')
    const values = {
      '--margin-action': action,
      '--margin-on-action': onAction,
      '--margin-accent': action,
      '--margin-accent-ink': onAction,
      '--margin-action-text': actionText,
      '--margin-primary-hover': hover,
      '--margin-primary-pressed': pressed,
    }
    root.setAttribute('data-brand', '')
    for (const [key, value] of Object.entries(values)) root.style.setProperty(key, value)
    return () => {
      for (const key of Object.keys(values)) root.style.removeProperty(key)
      if (!previous) root.removeAttribute('data-brand')
    }
  }, [action, onAction, actionText, hover, pressed])

  const icon = brand && (brand.mark ?? brand.monogramIcon)
  useLayoutEffect(() => {
    if (!icon) return
    const original = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    const link = document.createElement('link')
    link.rel = 'icon'
    link.href = icon
    link.type = icon.startsWith('data:image/png') ? 'image/png' : 'image/svg+xml'
    if (original) original.replaceWith(link)
    else document.head.append(link)
    return () => {
      if (original) link.replaceWith(original)
      else link.remove()
    }
  }, [icon])
  return brand ?? instanceBrand
}

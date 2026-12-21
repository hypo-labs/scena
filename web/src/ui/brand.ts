export type BrandPair = { action: string, onAction: string }
export type Brand = {
  name: string
  mark: string | null
  monogram: string
  light: BrandPair
  dark: BrandPair
}

// Only the serving process supplies this inert metadata. Color rules arrive
// in a same-origin stylesheet, before the React tree mounts.
const metadata = document.querySelector<HTMLMetaElement>('meta[name="scena-brand"]')
export const instanceBrand: Brand | undefined = metadata ? JSON.parse(metadata.content) : undefined
export const brandName = instanceBrand?.name ?? 'Scena'

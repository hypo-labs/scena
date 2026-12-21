import { useLayoutEffect } from 'react'
import { brandName } from './ui/brand'

export function usePageTitle(title?: string) {
  useLayoutEffect(() => {
    document.title = title ? `${title} · ${brandName}` : brandName
    return () => { document.title = brandName }
  }, [title])
}

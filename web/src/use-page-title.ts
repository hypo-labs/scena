import { useLayoutEffect } from 'react'
import { brandName } from './ui/brand'

export function usePageTitle(title?: string, name = brandName) {
  useLayoutEffect(() => {
    document.title = title ? `${title} · ${name}` : name
    return () => { document.title = brandName }
  }, [title, name])
}

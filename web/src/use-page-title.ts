import { useLayoutEffect } from 'react'

export function usePageTitle(title?: string) {
  useLayoutEffect(() => {
    document.title = title ? `${title} · Scena` : 'Scena'
    return () => { document.title = 'Scena' }
  }, [title])
}

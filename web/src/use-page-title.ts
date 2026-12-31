import { instanceName } from './instance'
import { useLayoutEffect } from 'react'

export function usePageTitle(title?: string) {
  useLayoutEffect(() => {
    document.title = title ? `${title} · ${instanceName}` : instanceName
    return () => { document.title = instanceName }
  }, [title])
}

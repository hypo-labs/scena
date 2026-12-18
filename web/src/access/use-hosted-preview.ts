import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { HostedError, loadPreviewTicket, validatedTicket } from './hosted-api'
import type { Session } from './hosted-api'

export function useHostedPreview(review: string | undefined, session: Session | undefined, revision: string | undefined,
                                 snapshotUrl: string | undefined, generation: string, refresh: () => Promise<unknown>, connect?: string) {
  const [ticket, setTicket] = useState<{ generation: string, url: string }>()
  const loadedRevision = useRef<string>(undefined)
  const path = snapshotUrl?.split('?')[0]
  const snapshotTicket = useEffectEvent((path: string) => snapshotUrl && validatedTicket(snapshotUrl, path))
  const accessChanged = useEffectEvent(() => { void refresh().catch(() => {}) })
  useEffect(() => {
    if (!review || !session || !revision || !path) return
    const controller = new AbortController()
    const initialTicket = !connect && loadedRevision.current !== revision ? snapshotTicket(path) : undefined
    loadedRevision.current = revision
    if (initialTicket) {
      setTicket({ generation, url: initialTicket })
      return
    }
    let retry = 0
    const requestTicket = async () => {
      try {
        const url = await loadPreviewTicket('/api/reviews/' + encodeURIComponent(review), session, revision, path, controller.signal, connect)
        if (!controller.signal.aborted) setTicket({ generation, url })
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof HostedError && [401, 403, 404].includes(error.status)) accessChanged()
        else retry = window.setTimeout(requestTicket, 2000)
      }
    }
    void requestTicket()
    return () => {
      controller.abort()
      clearTimeout(retry)
    }
  }, [review, session, revision, path, generation, connect])
  return path && ticket?.generation === generation ? ticket.url : undefined
}

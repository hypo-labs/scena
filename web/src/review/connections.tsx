import { Dialog } from '@base-ui/react/dialog'
import { useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { IconButton, ReviewButton } from '../ui/review-controls'
import type { Snapshot } from './use-review'

// The storage key identifies the reader on this shell origin. The value contains
// only the accepted review revision and grant details, never a preview URL or proof.
export function useConnections(review: Snapshot | undefined, reader: string | undefined,
                               notify: (message: string) => void) {
  const grant = review?.connect
  const storageKey = review && reader ? 'scena/connections/' + JSON.stringify([reader, review.review]) : undefined
  const signature = grant && JSON.stringify([review.revision, grant.id, grant.origins])
  const scope = signature && JSON.stringify([storageKey, review.review, signature])
  function savedChoice() {
    if (!signature || !storageKey) return false
    try { return localStorage.getItem(storageKey) === signature }
    catch { return false }
  }
  const [choice, setChoice] = useState<{ scope?: string, online: boolean, remembered: boolean, open: boolean }>({
    online: false, remembered: false, open: false,
  })
  if (choice.scope !== scope) {
    const remembered = savedChoice()
    setChoice({ scope, online: remembered, remembered, open: false })
  }
  const online = !!scope && choice.scope === scope && choice.online
  const open = !!scope && choice.scope === scope && choice.open
  const remembered = online && choice.remembered

  useLayoutEffect(() => {
    if (!storageKey || !signature) return
    function revoke(event: StorageEvent) {
      // A grant may be activated only by this reader's explicit action or a
      // saved choice on entry. Changes in another tab can only revoke it.
      if (event.key === null || (event.key === storageKey && event.oldValue === signature && event.newValue !== signature)) {
        setChoice(current => ({ ...current, online: false, remembered: false, open: false }))
      }
    }
    function revalidateSaved() {
      if (savedChoice()) return
      setChoice(current => current.remembered ? { ...current, online: false, remembered: false, open: false } : current)
    }
    window.addEventListener('storage', revoke)
    window.addEventListener('pageshow', revalidateSaved)
    revalidateSaved()
    return () => {
      window.removeEventListener('storage', revoke)
      window.removeEventListener('pageshow', revalidateSaved)
    }
  }, [storageKey, signature])

  function show() { setChoice(current => ({ ...current, open: true })) }
  function close() { setChoice(current => ({ ...current, open: false })) }
  function allow(remember: boolean) {
    if (!scope || choice.scope !== scope) return
    let saved = false
    if (remember && storageKey && signature) {
      try {
        localStorage.setItem(storageKey, signature)
        saved = true
      } catch {
        notify('Could not remember connections. Access is on for this visit.')
      }
    }
    setChoice({ scope, online: true, remembered: saved, open: false })
  }
  function turnOff() {
    if (storageKey && signature) {
      try {
        if (localStorage.getItem(storageKey) === signature) localStorage.removeItem(storageKey)
      } catch {
        if (remembered) notify('Connections are off. Could not clear the saved choice in browser storage.')
      }
    }
    setChoice({ scope, online: false, remembered: false, open: false })
  }
  return { grant, scope, online, open, canRemember: Boolean(storageKey), show, close, allow, turnOff }
}

export function ConnectionsDialog({ connections, container, trigger }: {
  connections: ReturnType<typeof useConnections>, container: RefObject<HTMLDivElement | null>,
  trigger: RefObject<HTMLButtonElement | null>,
}) {
  const { grant, scope, online, open, canRemember, close, allow, turnOff } = connections
  const title = useRef<HTMLHeadingElement>(null)
  const [remember, setRemember] = useState(false)
  useLayoutEffect(() => { if (!open) setRemember(false) }, [open])
  if (!grant) return null
  return <Dialog.Root open={open} onOpenChange={next => { if (!next) { close(); setRemember(false) } }}>
    <Dialog.Portal container={container} className="contents">
      <Dialog.Backdrop data-ui className="connections-backdrop fixed inset-0 z-30" />
      <Dialog.Viewport data-ui className="connections-viewport absolute inset-0 z-30 grid justify-items-center overflow-auto">
        <Dialog.Popup className="connections-popup rounded-surface border border-solid border-border bg-panel p-4 outline-none shadow-lift"
          key={scope} initialFocus={() => title.current} finalFocus={() => trigger.current}>
          <div className="-mt-1 -mr-1 flex items-center justify-between gap-2">
            <Dialog.Title ref={title} tabIndex={-1} className="review-heading m-0 outline-none">External connections</Dialog.Title>
            <Dialog.Close render={<IconButton icon="close" label="Close external connections" className="min-h-11 min-w-11 shrink-0" />} />
          </div>
          <Dialog.Description className="mt-1 mb-3 text-sm text-muted">
            {online ? 'This artifact can send' : 'Allowing access lets this artifact send'} data from your browser to the approved {grant.origins.length === 1 ? 'destination' : 'destinations'} below.
          </Dialog.Description>
          <ul aria-label="Approved destinations" tabIndex={grant.origins.length > 3 ? 0 : undefined} className="m-0 max-h-40 overflow-auto list-none rounded-control border border-solid border-border bg-field px-3 py-2 text-sm">
            {grant.origins.map(origin => <li key={origin} className="py-1 font-semibold [overflow-wrap:anywhere]">{origin}</li>)}
          </ul>
          <p className="my-3 text-sm text-muted">
            Changing access reloads the preview. Unsaved changes in the artifact may be lost.
            {online ? ' Turning off also clears any saved choice.' : canRemember ? ' Access lasts for this visit unless you remember it.' : ' Access lasts for this visit.'}
          </p>
          {!online && canRemember && <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" className="size-[18px] shrink-0 accent-action" checked={remember}
              onChange={event => setRemember(event.target.checked)} />
            Remember for this version in this browser
          </label>}
          <div className="mt-3 flex flex-wrap justify-end gap-2 text-sm">
            <Dialog.Close render={<ReviewButton className="min-h-11 px-3" />}>{online ? 'Cancel' : 'Keep off'}</Dialog.Close>
            <ReviewButton primary className="min-h-11 px-3" onClick={() => {
              if (online) turnOff()
              else allow(remember)
              setRemember(false)
            }}>{online ? 'Turn off' : 'Allow'}</ReviewButton>
          </div>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}

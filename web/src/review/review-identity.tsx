import { Dialog } from '@base-ui/react/dialog'
import { useRef, useState, useSyncExternalStore } from 'react'
import type { RefObject } from 'react'
import { IconButton, ReviewButton } from '../ui/review-controls'

const nameKey = 'scena/display-name'

const listeners = new Set<() => void>()
let temporaryName: string | null = null

function storedName() {
  try { return temporaryName ?? localStorage.getItem(nameKey) }
  catch { return null }
}

function subscribe(notify: () => void) {
  // A storage event only reaches other tabs. Embedded reviews share one document.
  listeners.add(notify)
  function refresh(event: StorageEvent) {
    if (event.key === nameKey || event.key === null) {
      temporaryName = null
      notify()
    }
  }
  window.addEventListener('storage', refresh)
  return () => {
    listeners.delete(notify)
    window.removeEventListener('storage', refresh)
  }
}

export function useDisplayName(enabled: boolean) {
  return useSyncExternalStore(enabled ? subscribe : () => () => {}, enabled ? storedName : () => null)
}

export function useReviewIdentity(showOnFirstUse: boolean, enabled: boolean) {
  const saved = useDisplayName(enabled)
  const [editing, setEditing] = useState(showOnFirstUse && saved === null)

  function save(value: string) {
    const name = value.trim()
    setEditing(false)
    try {
      localStorage.setItem(nameKey, name)
      temporaryName = null
    } catch { temporaryName = name }
    for (const notify of listeners) notify()
  }

  return { name: saved || undefined, editing, setEditing, save }
}

type DisplayNameDialogProps = {
  open: boolean
  name?: string
  container: RefObject<HTMLElement | null>
  finalFocus: () => HTMLButtonElement | null
  onSave: (name: string) => void
  onClose: () => void
}

export function DisplayNameDialog({ open, name, container, finalFocus, onSave, onClose }: DisplayNameDialogProps) {
  const input = useRef<HTMLInputElement>(null)
  return <Dialog.Root open={open} onOpenChange={next => { if (!next) onClose() }}>
    <Dialog.Portal container={container} className="contents">
      <Dialog.Backdrop data-ui className="identity-backdrop fixed inset-0 z-30" />
      <Dialog.Viewport data-ui className="absolute inset-0 z-30 grid place-items-center overflow-auto p-4">
        <Dialog.Popup className="identity-popup w-full max-w-[400px] rounded-surface border border-solid border-border bg-panel outline-none"
          initialFocus={type => type === 'touch' || window.matchMedia('(pointer: coarse)').matches ? true : input.current}
          finalFocus={finalFocus}>
          <div className="-mt-1 -mr-1 flex items-center justify-between gap-2">
            <Dialog.Title className="review-heading m-0">Your display name</Dialog.Title>
            <Dialog.Close render={<IconButton icon="close" label="Close display name" className="shrink-0" />} />
          </div>
          <Dialog.Description className="mt-1 mb-4 text-sm leading-relaxed text-muted">
            Choose how your name appears in this review. You can change it later.
          </Dialog.Description>
          <DisplayNameForm input={input} name={name} onSave={onSave} />
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}

function DisplayNameForm({ input, name, onSave }:
  { input: RefObject<HTMLInputElement | null>, name?: string, onSave: (name: string) => void }) {
  const [draft, setDraft] = useState(name ?? '')
  return <form onSubmit={event => { event.preventDefault(); onSave(draft) }}>
    <label className="grid gap-2 text-sm font-semibold">
      <span>Display name <span className="font-normal text-muted">(optional)</span></span>
      <input ref={input} className="review-field min-h-11 w-full rounded-control px-2.5 text-sm font-normal phone:text-base touch:text-base"
        autoComplete="nickname" placeholder="Your name" value={draft} onChange={event =>
          setDraft(Array.from(event.target.value.replace(/\p{Cc}/gu, '')).slice(0, 80).join(''))} />
    </label>
    <div className="mt-4 flex flex-wrap justify-end gap-2 text-sm">
      {name
        ? <Dialog.Close render={<ReviewButton type="button" />}>Cancel</Dialog.Close>
        : <ReviewButton type="button" onClick={() => onSave('')}>Skip</ReviewButton>}
      <ReviewButton type="submit" primary disabled={!draft.trim() && !name}>Save name</ReviewButton>
    </div>
  </form>
}

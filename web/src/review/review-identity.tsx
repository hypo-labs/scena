import { Dialog } from '@base-ui/react/dialog'
import { useRef, useState } from 'react'
import type { RefObject } from 'react'
import { IconButton, ReviewButton } from '../ui/review-controls'

const nameKey = 'scena/display-name'

function storedName() {
  try { return localStorage.getItem(nameKey) }
  catch { return null }
}

export function useReviewIdentity(showOnFirstUse = true) {
  const [saved, setSaved] = useState(storedName)
  const [editing, setEditing] = useState(showOnFirstUse && saved === null)

  function save(value: string) {
    const name = value.trim()
    setSaved(name)
    setEditing(false)
    try { localStorage.setItem(nameKey, name) } catch {}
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
        <Dialog.Popup className="identity-popup w-full max-w-[400px] rounded-surface border border-solid border-border bg-panel p-4 outline-none"
          initialFocus={type => type === 'touch' || window.matchMedia('(pointer: coarse)').matches ? true : input.current}
          finalFocus={finalFocus}>
          <div className="-mt-1.5 -mr-1.5 flex items-center justify-between gap-2">
            <Dialog.Title className="review-heading m-0">Your display name</Dialog.Title>
            <Dialog.Close render={<IconButton icon="close" label="Close display name" className="shrink-0" />} />
          </div>
          <Dialog.Description className="mt-0.5 mb-4 text-[.8125rem] leading-relaxed text-muted">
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
    <label className="grid gap-1.5 text-[.8125rem] font-semibold">
      <span>Display name <span className="font-normal text-muted">(optional)</span></span>
      <input ref={input} className="review-field min-h-11 w-full rounded-control px-2.5 text-sm font-normal phone:text-base touch:text-base"
        autoComplete="nickname" placeholder="Your name" value={draft} onChange={event =>
          setDraft(Array.from(event.target.value.replace(/\p{Cc}/gu, '')).slice(0, 80).join(''))} />
    </label>
    <div className="mt-3 flex flex-wrap justify-end gap-1.5 text-[.8125rem]">
      {name
        ? <Dialog.Close render={<ReviewButton type="button" />}>Cancel</Dialog.Close>
        : <ReviewButton type="button" onClick={() => onSave('')}>Skip</ReviewButton>}
      <ReviewButton type="submit" primary disabled={!draft.trim() && !name}>Save name</ReviewButton>
    </div>
  </form>
}

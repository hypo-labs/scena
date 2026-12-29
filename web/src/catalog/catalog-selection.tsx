import { Dialog } from '@base-ui/react/dialog'
import { FileText, PanelsTopLeft, SquareCheck } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { HostedAccount } from '../access/hosted-app'
import { Button, Icon, IconButton } from '../ui/controls'
import { deleteResource, type DeleteResource } from '../ui/delete-resource'
import { CatalogTrigger, catalogKey, managedResource, type Summary } from './catalog-menu'
import { useCatalogHold } from './use-catalog-hold'

type Picked = DeleteResource & { key: string }

export function useCatalogSelection(items: Summary[], local: boolean, account: HostedAccount | undefined,
  reconcile: (deleted: Set<string>) => Promise<void>) {
  const [keys, setKeys] = useState<Set<string> | null>(null)
  const [confirmation, setConfirmation] = useState<Picked[]>()
  const [notice, setNotice] = useState('')
  const hold = useCatalogHold()
  const toggle = useRef<HTMLButtonElement>(null)
  const eligible = new Map<string, Picked>()
  for (const item of items) {
    const resource = managedResource(item, local)
    const key = catalogKey(item)
    if (resource) eligible.set(key, { ...resource, key })
  }
  const picked = Array.from(eligible.values()).filter(item => keys?.has(item.key))
  // Forget hidden picks even if a later filter change brings the same items back.
  if (keys && keys.size !== picked.length) setKeys(new Set(picked.map(item => item.key)))

  function change(next: Set<string> | null) {
    setNotice('')
    setKeys(next)
    if (!next) toggle.current?.focus({ preventScroll: true })
  }

  const selecting = !!keys
  useEffect(() => {
    if (!selecting || confirmation) return
    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('[role="dialog"], [role="menu"]')) change(null)
    }
    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [selecting, confirmation])

  function card(item: Summary, children: ReactNode) {
    const key = catalogKey(item)
    const allowed = eligible.has(key)
    const selected = keys?.has(key)
    return <li key={key} className="catalog-work" data-selected={selected}
      onPointerDown={allowed && !keys ? event => hold.start(event, () => change(new Set([key]))) : undefined}>
      <div className="contents" inert={selecting}>{children}</div>
      {keys ? <button type="button" aria-pressed={selected} aria-label={'Select ' + item.title}
        className="catalog-pick" disabled={!allowed} onClick={() => {
          const next = new Set(keys)
          if (selected) next.delete(key)
          else next.add(key)
          change(next)
        }}>
        {allowed && <span>{selected && <Icon name="check" />}</span>}
      </button> : <CatalogTrigger item={item} />}
    </li>
  }

  const all = picked.length > 0 && picked.length === eligible.size
  return {
    card, grid: hold.grid,
    toggle: <IconButton ref={toggle} icon={SquareCheck} className="catalog-toggle" label="Select items"
      title={keys ? 'Cancel selection' : 'Select items'} aria-pressed={selecting}
      disabled={!keys && !eligible.size} onClick={() => change(keys ? null : new Set())} />,
    dock: keys && <section aria-label="Selection actions" className="catalog-selection">
      {notice && <p role="alert">{notice}</p>}
      <IconButton icon="close" label="Cancel selection" title="Cancel selection" onClick={() => change(null)} />
      <strong role="status" className="tabular-nums">{picked.length} selected</strong>
      <Button disabled={!eligible.size} onClick={() => change(new Set(all ? [] : eligible.keys()))}>
        {all ? 'Deselect all' : 'Select all (' + eligible.size + ')'}
      </Button>
      <span className="catalog-divider" />
      <Button disabled={!picked.length} aria-label="Delete selected items"
        onClick={() => setConfirmation(picked)}>
        <Icon name="trash" /><span className="max-[460px]:hidden">Delete</span>
      </Button>
    </section>,
    dialog: confirmation && <SelectionDialog snapshot={confirmation} eligible={new Map(picked.map(item => [item.key, item]))} account={account}
      reconcile={reconcile} cancel={() => setConfirmation(undefined)} finish={(remaining, message) => {
        setConfirmation(undefined)
        change(remaining.size || message ? remaining : null)
        setNotice(message)
      }} />,
  }
}

function SelectionDialog({ snapshot, eligible, account, cancel, reconcile, finish }: {
  snapshot: Picked[], eligible: Map<string, Picked>, account?: HostedAccount, cancel: () => void,
  reconcile: (deleted: Set<string>) => Promise<void>, finish: (remaining: Set<string>, message: string) => void,
}) {
  const cancelButton = useRef<HTMLButtonElement>(null)
  const current = useRef<typeof eligible | null>(eligible)
  useLayoutEffect(() => {
    current.current = eligible
    return () => { current.current = null }
  }, [eligible])
  const [pending, setPending] = useState(false)
  const changed = snapshot.some(item => eligible.get(item.key)?.title !== item.title)
  const html = snapshot.some(item => item.kind === 'artifact')
  const canvas = snapshot.some(item => item.kind === 'canvas')
  const count = snapshot.length
  const noun = html && canvas ? 'items' : html ? count === 1 ? 'artifact' : 'artifacts' : count === 1 ? 'canvas' : 'canvases'
  const label = 'Delete ' + count + ' ' + noun

  async function confirm() {
    if (pending || changed) return
    setPending(true)
    const deleted = new Set<string>()
    const retry = new Set<string>()
    // Deleting an item can change other canvases. Serialize writes and check the latest poll before each one.
    for (const item of snapshot) {
      if (!current.current) return
      if (current.current.get(item.key)?.title !== item.title) continue
      try {
        const response = await deleteResource(item, account?.session, account?.onSessionEnded)
        if (response.status === 401) break
        if (response.ok) deleted.add(item.key)
        else if (response.status !== 403 && response.status !== 404) retry.add(item.key)
      } catch {
        retry.add(item.key)
      }
    }
    if (!current.current) return
    await reconcile(deleted)
    if (!current.current) return
    finish(retry, deleted.size === count ? '' : 'Confirmed ' + deleted.size + ' of ' + count + ' deletions. Check the remaining items.')
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !pending) cancel() }} disablePointerDismissal={pending}>
    <Dialog.Portal>
      <Dialog.Backdrop data-ui className="identity-backdrop fixed inset-0 z-40" />
      <Dialog.Viewport data-ui className="fixed inset-0 z-40 grid grid-cols-1 place-items-center overflow-auto p-4">
        <Dialog.Popup initialFocus={cancelButton} className="identity-popup w-full min-w-0 max-w-[440px] rounded-surface border border-solid border-border bg-panel outline-none">
          <Dialog.Title className="review-heading m-0">{label}?</Dialog.Title>
          <Dialog.Description className="my-3 text-sm leading-relaxed text-muted">
            Permanently removes {count === 1 ? 'this item' : 'these items'} and associated review data from Scena and every canvas.
            {html && ' Original HTML files stay on disk.'}
            {canvas && ' Unselected artifacts and canvases stay in Scena.'}
          </Dialog.Description>
          <ul className="m-0 max-h-[23dvh] list-none overflow-y-auto border-0 border-y border-solid border-border p-0 text-sm">
            {snapshot.map(item => <li key={item.key} className="flex items-center gap-2.5 py-2.5">
              <Icon name={item.kind === 'canvas' ? PanelsTopLeft : FileText} />
              <bdi className="[overflow-wrap:anywhere]">{eligible.has(item.key) || pending ? item.title : 'Unavailable item'}</bdi>
              <small className="ml-auto shrink-0 text-muted">{item.kind === 'canvas' ? 'Canvas' : 'HTML artifact'}</small>
            </li>)}
          </ul>
          {changed && !pending && <p role="alert">Items changed. Cancel and check your selection.</p>}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button ref={cancelButton} size="form" onClick={cancel} disabled={pending}>Cancel</Button>
            <Button size="form" variant="primary" className="catalog-confirm" onClick={confirm} disabled={pending || changed}>
              {pending ? 'Deleting…' : label}
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}

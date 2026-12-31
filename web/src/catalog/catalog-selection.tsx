import { instanceName } from '../instance'
import { Dialog } from '@base-ui/react/dialog'
import { FileText, PanelsTopLeft, SquareCheck } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { HostedAccount } from '../access/hosted-app'
import { Button, Icon, IconButton } from '../ui/controls'
import { deleteResource, type DeleteResource } from '../ui/delete-resource'
import { formatTime } from './artifact-item'
import { CatalogTrigger, catalogKey, managedResource, type Summary } from './catalog-menu'
import { useCatalogHold } from './use-catalog-hold'

type Picked = DeleteResource & { key: string }
type DeferredPick = { item: Picked, scope: string }
type Selection = Map<string, DeferredPick | null>

export function useCatalogSelection(items: Summary[], local: boolean, account: HostedAccount | undefined,
  reconcile: (deleted: Set<string>) => Promise<void>, scope: string, staleKinds: Set<DeleteResource['kind']>) {
  const [keys, setKeys] = useState<Selection | null>(null)
  const [confirmation, setConfirmation] = useState<Picked[]>()
  const [notice, setNotice] = useState<{ kind: 'status' | 'alert', message: string }>()
  const hold = useCatalogHold()
  const toggle = useRef<HTMLButtonElement>(null)
  const eligible = new Map<string, Picked>()
  for (const item of items) {
    const resource = managedResource(item, local)
    const key = catalogKey(item)
    if (resource) eligible.set(key, { ...resource, key })
  }
  // Keep uncertain writes through failed refreshes. A fresh list must affirm the
  // identity, title, permissions and filter before the item becomes selected again.
  const retained: Selection = new Map()
  if (keys) {
    for (const [key, deferred] of keys) {
      const item = eligible.get(key)
      if (!deferred && item) retained.set(key, null)
      else if (deferred?.scope === scope) {
        if (item?.title === deferred.item.title) retained.set(key, null)
        else if (staleKinds.has(deferred.item.kind)) retained.set(key, deferred)
      }
    }
    if (retained.size !== keys.size || [...retained].some(([key, value]) => keys.get(key) !== value)) setKeys(retained)
  }
  const picked = Array.from(eligible.values()).filter(item => retained.get(item.key) === null)

  function change(next: Selection | null) {
    setNotice(undefined)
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
    const selected = retained.get(key) === null
    return <li key={key} className="catalog-work" data-selected={selected}
      onPointerDown={allowed && !keys ? event => hold.start(event, () => change(new Map([[key, null]]))) : undefined}>
      <div className="contents" inert={selecting}>{children}</div>
      {keys ? <button type="button" aria-pressed={selected} aria-label={'Select ' + item.title}
        aria-description={['id' in item ? 'Canvas' : 'HTML artifact',
          'owner_name' in item && item.owner_name ? 'Owner ' + item.owner_name : '',
          item.organization ? 'Organization ' + item.organization.name : '',
          'Updated ' + formatTime(item.updated_at)].filter(Boolean).join(', ')}
        className="catalog-pick" disabled={!allowed} onClick={() => {
          const next: Selection = new Map(picked.map(item => [item.key, null]))
          if (selected) next.delete(key)
          else next.set(key, null)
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
      disabled={!keys && !eligible.size} onClick={() => change(keys ? null : new Map())} />,
    status: <p role="status" className={notice?.kind === 'status' ? 'text-sm text-muted' : 'sr-only'}>
      {notice?.kind === 'status' && notice.message}
    </p>,
    dock: keys && <section aria-label="Selection actions" className="catalog-selection">
      {notice?.kind === 'alert' && <p role="alert">{notice.message}</p>}
      <IconButton icon="close" label="Cancel selection" title="Cancel selection" onClick={() => change(null)} />
      <strong role="status" className="tabular-nums">{picked.length} selected</strong>
      <Button disabled={!eligible.size} onClick={() => change(all ? new Map() : new Map(Array.from(eligible.keys(), key => [key, null] as const)))}>
        {all ? 'Deselect all' : 'Select all (' + eligible.size + ')'}
      </Button>
      <span className="catalog-divider" />
      <Button disabled={!picked.length} aria-label="Delete selected items"
        onClick={() => setConfirmation(picked)}>
        <Icon name="trash" /><span className="max-[460px]:hidden">Delete</span>
      </Button>
    </section>,
    dialog: confirmation && <SelectionDialog snapshot={confirmation} eligible={new Map(picked.map(item => [item.key, item]))} account={account}
      reconcile={reconcile} cancel={() => setConfirmation(undefined)} finish={(remaining, deleted, count) => {
        setConfirmation(undefined)
        const submitted = new Set(confirmation.map(item => item.key))
        setKeys(previous => {
          const next: Selection = new Map([...(previous ?? [])].filter(([key]) => !submitted.has(key)))
          for (const item of remaining) next.set(item.key, { item, scope })
          return next.size || deleted !== count ? next : null
        })
        if (deleted === count) {
          setNotice({ kind: 'status', message: 'Deleted ' + count + (count === 1 ? ' item.' : ' items.') })
          if (keys?.size === count) toggle.current?.focus({ preventScroll: true })
        } else {
          setNotice({ kind: 'alert', message: 'Confirmed ' + deleted + ' of ' + count + ' deletions. Check the remaining items.' })
        }
      }} />,
  }
}

function SelectionDialog({ snapshot, eligible, account, cancel, reconcile, finish }: {
  snapshot: Picked[], eligible: Map<string, Picked>, account?: HostedAccount, cancel: () => void,
  reconcile: (deleted: Set<string>) => Promise<void>, finish: (remaining: Picked[], deleted: number, count: number) => void,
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
    const retry: Picked[] = []
    // Deleting an item can change other canvases. Serialize writes and check the latest poll before each one.
    for (const item of snapshot) {
      if (!current.current) return
      if (current.current.get(item.key)?.title !== item.title) continue
      try {
        const response = await deleteResource(item, account?.session, account?.onSessionEnded)
        if (response.status === 401) break
        if (response.ok) deleted.add(item.key)
        else if (response.status !== 403 && response.status !== 404) retry.push(item)
      } catch {
        retry.push(item)
      }
    }
    if (!current.current) return
    await reconcile(deleted)
    if (!current.current) return
    finish(retry, deleted.size, count)
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !pending) cancel() }} disablePointerDismissal={pending}>
    <Dialog.Portal>
      <Dialog.Backdrop data-ui className="identity-backdrop fixed inset-0 z-40" />
      <Dialog.Viewport data-ui className="fixed inset-0 z-40 grid grid-cols-1 place-items-center overflow-auto p-4">
        <Dialog.Popup initialFocus={cancelButton} className="identity-popup w-full min-w-0 max-w-[440px] rounded-surface border border-solid border-border bg-panel outline-none">
          <Dialog.Title className="review-heading m-0">{label}?</Dialog.Title>
          <Dialog.Description className="my-3 text-sm leading-relaxed text-muted">
            Permanently removes {count === 1 ? 'this item' : 'these items'} and associated review data from {instanceName} and every canvas.
            {html && ' Original HTML files stay on disk.'}
            {canvas && ` Unselected artifacts and canvases stay in ${instanceName}.`}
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

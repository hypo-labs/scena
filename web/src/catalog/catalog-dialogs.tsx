import { Dialog } from '@base-ui/react/dialog'
import { useRef, useState, type ReactNode } from 'react'
import { ReviewButton } from '../ui/review-controls'
import type { DeleteResource } from '../ui/delete-resource'

function CatalogDialog({ title, pending, onCancel, children }: {
  title: string, pending: boolean, onCancel: () => void, children: ReactNode,
}) {
  return <Dialog.Root open onOpenChange={open => { if (!open && !pending) onCancel() }} disablePointerDismissal={pending}>
    <Dialog.Portal>
      <Dialog.Backdrop className="identity-backdrop fixed inset-0 z-40" />
      <Dialog.Viewport className="fixed inset-0 z-40 grid place-items-center overflow-auto p-4">
        <Dialog.Popup className="identity-popup w-full max-w-[420px] rounded-surface border border-solid border-border bg-panel p-6 outline-none">
          <Dialog.Title className="review-heading m-0 mb-3">{title}</Dialog.Title>
          {children}
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}

export function RenameDialog({ resource, onRename, onCancel }: {
  resource: DeleteResource, onRename: (title: string) => Promise<void>, onCancel: () => void,
}) {
  const [title, setTitle] = useState(resource.title)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  return <CatalogDialog title={'Rename ' + resource.kind} pending={pending} onCancel={onCancel}>
    <form onSubmit={async event => {
      event.preventDefault()
      if (!title.trim() || pending) return
      setPending(true)
      setError('')
      try { await onRename(title.trim()) } catch { setError('Could not rename this item. Try again.') }
      finally { setPending(false) }
    }}>
      <label className="block text-sm text-muted">Title
        <input autoFocus onFocus={event => event.target.select()} className="review-field mt-1 block w-full rounded-control p-2 text-base"
          value={title} required maxLength={100} disabled={pending} onChange={event => setTitle(event.target.value)} />
      </label>
      {error && <p role="alert" className="text-sm text-[var(--margin-rust)]">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <ReviewButton type="button" disabled={pending} onClick={onCancel}>Cancel</ReviewButton>
        <ReviewButton type="submit" primary disabled={!title.trim() || pending}>{pending ? 'Saving…' : 'Save'}</ReviewButton>
      </div>
    </form>
  </CatalogDialog>
}

export function ImportDialog({ destination, onImport, onCancel }: {
  destination: string, onImport: (name: string, html: string) => Promise<void>, onCancel: () => void,
}) {
  const input = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  return <CatalogDialog title="Import HTML" pending={pending} onCancel={onCancel}>
    <Dialog.Description className="text-sm text-muted">
      Add a copy to {destination}. Changes to the original file stay separate.
    </Dialog.Description>
    <form onSubmit={async event => {
      event.preventDefault()
      const file = input.current?.files?.[0]
      if (pending) return
      if (!file || !(/\.html?$/i.test(file.name) || file.type === 'text/html')) {
        setError('Choose an HTML file to continue.')
        return
      }
      setPending(true)
      setError('')
      try {
        const bytes = await file.arrayBuffer()
        let html: string
        try {
          // Preserve the original bytes, including any UTF-8 byte order mark.
          html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
        } catch {
          setError('Choose an HTML file encoded as UTF-8.')
          return
        }
        await onImport(file.name, html)
      } catch { setError('Could not import this HTML file. Try again.') }
      finally { setPending(false) }
    }}>
      <input ref={input} aria-label="HTML file" type="file" accept=".html,.htm,text/html" disabled={pending} className="max-w-full text-sm" />
      {error && <p role="alert" className="text-sm text-[var(--margin-rust)]">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <ReviewButton type="button" disabled={pending} onClick={onCancel}>Cancel</ReviewButton>
        <ReviewButton type="submit" primary disabled={pending}>{pending ? 'Importing…' : 'Import'}</ReviewButton>
      </div>
    </form>
  </CatalogDialog>
}

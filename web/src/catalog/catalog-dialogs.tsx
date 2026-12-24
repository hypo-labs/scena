import { Dialog } from '@base-ui/react/dialog'
import { FileCheck2, Upload } from 'lucide-react'
import { useRef, useState, type ReactNode } from 'react'
import { HostedError } from '../access/hosted-api'
import { requestId } from '../request-id'
import { ReviewButton } from '../ui/review-controls'
import type { DeleteResource } from '../ui/delete-resource'

function CatalogDialog({ title, pending, onCancel, children }: {
  title: string, pending: boolean, onCancel: () => void, children: ReactNode,
}) {
  return <Dialog.Root open onOpenChange={open => { if (!open && !pending) onCancel() }} disablePointerDismissal={pending}>
    <Dialog.Portal>
      <Dialog.Backdrop className="identity-backdrop fixed inset-0 z-40" />
      <Dialog.Viewport className="fixed inset-0 z-40 grid grid-cols-1 place-items-center overflow-auto p-4">
        <Dialog.Popup className="identity-popup w-full max-w-[420px] rounded-surface border border-solid border-border bg-panel outline-none">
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
      {error && <p role="alert" className="text-sm">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <ReviewButton className="min-h-11 px-4" type="button" disabled={pending} onClick={onCancel}>Cancel</ReviewButton>
        <ReviewButton className="min-h-11 px-4" type="submit" primary disabled={!title.trim() || pending}>{pending ? 'Saving…' : 'Save'}</ReviewButton>
      </div>
    </form>
  </CatalogDialog>
}

export type ImportPayload = { attempt: string, title: string, html: string, organization_id?: string }

export function ImportDialog({ destination, organizationId, onImport, onCancel }: {
  destination?: string, organizationId?: string, onImport: (payload: ImportPayload) => Promise<void>, onCancel: () => void,
}) {
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [retry, setRetry] = useState<ImportPayload>()
  const submitting = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  function choose(files: FileList) {
    const next = files[0]
    if (files.length !== 1 || !next || !(/\.html?$/i.test(next.name) || next.type === 'text/html')) {
      setFile(undefined)
      setError(files.length > 1 ? 'Choose one HTML file at a time.' : 'Choose an HTML file to continue.')
      return
    }
    // Match the portable HTML limit before reading the file into memory.
    if (next.size > 5 * 1024 * 1024) {
      setFile(undefined)
      setError('Choose an HTML file of 5 MiB or less.')
      return
    }
    setError('')
    setFile(next)
  }

  return <CatalogDialog title="Import HTML" pending={pending} onCancel={onCancel}>
    <Dialog.Description className="text-sm text-muted [overflow-wrap:anywhere]">
      Scena saves a copy {destination ? <>in <strong>{destination}</strong></> : 'on this computer'}. Later edits to the original file won’t change this copy.
    </Dialog.Description>
    <form onSubmit={async event => {
      event.preventDefault()
      if (submitting.current || !file) return
      submitting.current = true
      setPending(true)
      setError('')
      let payload = retry
      try {
        if (!payload) {
          const bytes = await file.arrayBuffer()
          let html: string
          try {
            // Preserve the original bytes, including any UTF-8 byte order mark.
            html = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
          } catch {
            setFile(undefined)
            setError('Choose an HTML file encoded as UTF-8.')
            return
          }
          const title = file.name.replace(/\.html?$/i, '').trim() || 'Untitled artifact'
          payload = { attempt: requestId(), html, title, organization_id: organizationId }
        }
        await onImport(payload)
      } catch (error) {
        if (payload && (retry || !(error instanceof HostedError))) {
          setRetry(payload)
          setError('Import unconfirmed. Retry to finish without creating a duplicate.')
        } else {
          setError('Could not import this HTML file. Try again.')
        }
      } finally {
        submitting.current = false
        setPending(false)
      }
    }}>
      <input ref={input} aria-label="HTML file" type="file" accept=".html,.htm,text/html" hidden disabled={pending || !!retry}
        onChange={event => {
          const files = event.currentTarget.files
          if (files?.length) choose(files)
          event.currentTarget.value = ''
        }} />
      <button className="catalog-drop" type="button" disabled={pending || !!retry} data-dragging={dragging || undefined}
        onClick={() => input.current?.click()}
        onDragOver={event => {
          event.preventDefault()
          const accept = !pending && !retry && event.dataTransfer.types.includes('Files')
          event.dataTransfer.dropEffect = accept ? 'copy' : 'none'
          setDragging(accept)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          event.preventDefault()
          setDragging(false)
          if (!pending && !retry) choose(event.dataTransfer.files)
        }}>
        {file ? <FileCheck2 size={24} strokeWidth={1.6} aria-hidden /> : <Upload size={24} strokeWidth={1.6} aria-hidden />}
        <strong>{file ? file.name : 'Choose an HTML file'}</strong>
        {!retry && <span>{file ? 'Choose another file' : 'or drop it here'}</span>}
      </button>
      <span className="sr-only" role="status">{pending ? 'Importing…' : file && 'Selected ' + file.name}</span>
      {error && <p role="alert" className="text-sm">{error}</p>}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <ReviewButton className="min-h-11 px-4" type="button" disabled={pending} onClick={onCancel}>Cancel</ReviewButton>
        <ReviewButton className="min-h-11 px-4" type="submit" primary disabled={!file || pending}>{pending ? 'Importing…' : retry ? 'Retry import' : 'Import'}</ReviewButton>
      </div>
    </form>
  </CatalogDialog>
}

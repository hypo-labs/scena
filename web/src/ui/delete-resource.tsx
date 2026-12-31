import { instanceName } from '../instance'
import { useRef, useState } from 'react'
import { Dialog } from '@base-ui/react/dialog'
import { Menu } from '@base-ui/react/menu'
import { hostedWrite, type Session } from '../access/hosted-api'
import { resourceHeaders } from '../local-access'
import { MenuItem, MenuPopup } from './menu'
import { Button, buttonClass, Icon } from './controls'

export type DeleteResource = { kind: 'artifact' | 'canvas', id: string, title: string }

export function DeleteResourceItem({ kind, onClick }: { kind: DeleteResource['kind'], onClick: () => void }) {
  return <MenuItem className="text-danger" onClick={onClick}>
    <Icon name="trash" />Delete {kind}
  </MenuItem>
}

export function ResourceMenu({ resource, onDelete, triggerClass, style, label, children }: {
  resource: DeleteResource, onDelete: (resource: DeleteResource) => void,
  triggerClass?: string, style?: React.CSSProperties, label?: string, children?: React.ReactNode,
}) {
  return <Menu.Root>
    <Menu.Trigger data-ui aria-label={label ?? 'Options for ' + resource.title} className={triggerClass ?? buttonClass + ' relative grid place-items-center px-0'} style={style}>
      <Icon name="more" />
    </Menu.Trigger>
    <Menu.Portal><Menu.Positioner data-ui side="bottom" align="end" sideOffset={4} className="z-20">
      <MenuPopup>
        {children}
        <DeleteResourceItem kind={resource.kind} onClick={() => onDelete(resource)} />
      </MenuPopup>
    </Menu.Positioner></Menu.Portal>
  </Menu.Root>
}

export async function deleteResource(resource: DeleteResource, session?: Session, onSessionEnded?: () => void) {
  const path = '/api/' + (resource.kind === 'artifact' ? 'reviews' : 'boards') + '/' + encodeURIComponent(resource.id) + '/delete'
  const response = await (session ? hostedWrite(path, session) : fetch(path, {
    method: 'POST', headers: resourceHeaders(resource.kind, resource.id),
    referrerPolicy: 'same-origin', signal: AbortSignal.timeout(60000),
  }))
  if (response.status === 401 && session) onSessionEnded?.()
  return response
}

export function DeleteResourceDialog({ resource, session, onCancel, onDeleted, onSessionEnded }: {
  resource: DeleteResource, session?: Session, onCancel: () => void, onDeleted: () => void | Promise<void>, onSessionEnded?: () => void,
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const cancel = useRef<HTMLButtonElement>(null)
  async function confirm() {
    if (pending) return
    setPending(true)
    setError('')
    try {
      const response = await deleteResource(resource, session, onSessionEnded)
      if (response.status === 401 && session) return
      if (!response.ok) {
        setError(response.status === 403 ? 'You no longer have permission to delete this item.' : 'Could not delete this item. Refresh the page and try again.')
        return
      }
      await onDeleted()
    } catch {
      setError('Could not confirm deletion. Try again.')
    } finally {
      setPending(false)
    }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !pending) onCancel() }} disablePointerDismissal={pending}>
    <Dialog.Portal>
      <Dialog.Backdrop data-ui className="identity-backdrop fixed inset-0 z-40" />
      <Dialog.Viewport data-ui className="fixed inset-0 z-40 grid place-items-center overflow-auto p-4">
        <Dialog.Popup className="identity-popup w-full max-w-[420px] rounded-surface border border-solid border-border bg-panel outline-none"
          initialFocus={cancel}>
          <Dialog.Title className="review-heading m-0">Delete {resource.kind}?</Dialog.Title>
          <Dialog.Description className="my-3 text-sm leading-relaxed text-muted">
            <strong className="text-ink [overflow-wrap:anywhere]">{resource.title}</strong> will be permanently removed from {instanceName} and every canvas where it appears.
            {resource.kind === 'artifact' ? ' This deletes its review, comments, revision history and saved requests. Original HTML files on disk are kept.' : ' This deletes its layout, annotations, discussions and saved requests. Artifacts and child canvases are kept.'}
          </Dialog.Description>
          {error && <p role="alert" className="text-sm">{error}</p>}
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <Button ref={cancel} onClick={onCancel} disabled={pending}>Cancel</Button>
            <Button variant="primary" onClick={confirm} disabled={pending}>{pending ? 'Deleting…' : 'Delete ' + resource.kind}</Button>
          </div>
        </Dialog.Popup>
      </Dialog.Viewport>
    </Dialog.Portal>
  </Dialog.Root>
}

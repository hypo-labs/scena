import { Menu } from '@base-ui/react/menu'
import { Download, Eye, MessageCircle, Pencil } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { resourceHeaders } from '../local-access'
import { DeleteResourceItem, type DeleteResource } from '../ui/delete-resource'
import { MenuItem, MenuPopup } from '../ui/menu'
import { buttonClass, Icon } from '../ui/controls'
import type { BoardSummary } from './canvas-item'
import type { ReviewSummary } from './catalog-app'

export type Summary = BoardSummary | ReviewSummary
type Actions = {
  onDelete: (resource: DeleteResource) => void
  onRename: (resource: DeleteResource) => void
}

export function catalogKey(item: Summary) {
  return 'id' in item ? 'board-' + item.id : 'review-' + item.review
}

export function managedResource(item: Summary, local: boolean): DeleteResource | undefined {
  const resource: DeleteResource = 'id' in item
    ? { kind: 'canvas', id: item.id, title: item.title }
    : { kind: 'artifact', id: item.review, title: item.title }
  const manage = local ? !!resourceHeaders(resource.kind, resource.id).Authorization : item.can_delete
  return manage ? resource : undefined
}

export function CatalogTrigger({ item }: { item: Summary }) {
  return <Menu.Trigger payload={catalogKey(item)} aria-label={'Options for ' + item.title} className={buttonClass + ' catalog-dots'}>
    <Icon name="more" />
  </Menu.Trigger>
}

// Only one menu can be open. Keep its trigger on every card, including offscreen cards.
export function CatalogMenu({ items, children, ...props }: Actions & {
  items: Summary[], children: ReactNode, local: boolean,
}) {
  const actions = useRef<Menu.Root.Actions>(null)
  return <Menu.Root<string> actionsRef={actions}>
    {({ payload }) => <>
      {children}
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-20">
          <MenuPopup>
            <CatalogActions {...props} items={items} active={payload} close={() => actions.current?.close()} />
          </MenuPopup>
        </Menu.Positioner>
      </Menu.Portal>
    </>}
  </Menu.Root>
}

function CatalogActions({ items, active, local, close, onDelete, onRename }: Actions & {
  items: Summary[], active?: string, local: boolean, close: () => void,
}) {
  // Resolve against the current filtered response so a poll can withdraw access while open.
  const item = items.find(item => catalogKey(item) === active)
  useLayoutEffect(() => { if (!item) close() }, [item, close])
  if (!item) return null
  const resource = managedResource(item, local)
  const rename = resource && <MenuItem onClick={() => onRename(resource)}>
    <Pencil size={16} />Rename
  </MenuItem>
  const remove = resource && <DeleteResourceItem kind={resource.kind} onClick={() => onDelete(resource)} />
  if ('id' in item) return <>
    <MenuItem onClick={() => { location.href = '/boards/' + encodeURIComponent(item.id) }}>
      <Eye size={16} />Open canvas
    </MenuItem>
    {rename}
    {remove}
  </>

  const artifact = '/reviews/' + encodeURIComponent(item.review)
  const discussion = artifact + '?threads=' + (item.open_threads || !item.total_threads ? 'open' : 'resolved')
  return <>
    <MenuItem onClick={() => { location.href = artifact }}>
      <Eye size={16} />View artifact
    </MenuItem>
    {rename}
    <MenuItem onClick={() => { location.href = discussion }}>
      <MessageCircle size={16} />Open discussion
    </MenuItem>
    {!local && <MenuItem onClick={() => { location.href = '/api' + artifact + '/export' }}>
      <Download size={16} />Download HTML
    </MenuItem>}
    {remove}
    <div className="border-0 border-t border-solid border-border px-2.5 py-2 text-xs text-muted">
      <div title={item.revision}>Revision {item.revision.slice(0, 8)}</div>
      <div title={item.review}>Review {item.review.slice(0, 8)}</div>
    </div>
  </>
}

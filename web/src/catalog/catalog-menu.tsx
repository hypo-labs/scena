import { Menu } from '@base-ui/react/menu'
import { Download, Eye, MessageCircle, Pencil } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { resourceHeaders } from '../local-access'
import { DeleteResourceItem, type DeleteResource } from '../ui/delete-resource'
import { menuItem, menuPopup } from '../ui/menu'
import { buttonClass, Icon } from '../ui/review-controls'
import type { BoardSummary } from './canvas-item'
import type { ReviewSummary } from './catalog-app'

type Summary = BoardSummary | ReviewSummary
type Actions = {
  onDelete: (resource: DeleteResource) => void
  onRename: (resource: DeleteResource) => void
}

export function catalogKey(item: Summary) {
  return 'id' in item ? 'board-' + item.id : 'review-' + item.review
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
          <Menu.Popup className={menuPopup}>
            <CatalogActions {...props} items={items} active={payload} close={() => actions.current?.close()} />
          </Menu.Popup>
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
  const resource: DeleteResource = 'id' in item
    ? { kind: 'canvas', id: item.id, title: item.title }
    : { kind: 'artifact', id: item.review, title: item.title }
  const manage = local ? !!resourceHeaders(resource.kind, resource.id).Authorization : item.can_delete
  const rename = manage && <Menu.Item className={menuItem + ' gap-2'} onClick={() => onRename(resource)}>
    <Pencil size={16} />Rename
  </Menu.Item>
  const remove = manage && <DeleteResourceItem kind={resource.kind} onClick={() => onDelete(resource)} />
  if ('id' in item) return <>
    <Menu.Item className={menuItem + ' gap-2'} onClick={() => { location.href = '/boards/' + encodeURIComponent(item.id) }}>
      <Eye size={16} />Open canvas
    </Menu.Item>
    {rename}
    {remove}
  </>

  const artifact = '/reviews/' + encodeURIComponent(item.review)
  const discussion = artifact + '?threads=' + (item.open_threads || !item.total_threads ? 'open' : 'resolved')
  return <>
    <Menu.Item className={menuItem + ' gap-2'} onClick={() => { location.href = artifact }}>
      <Eye size={16} />View artifact
    </Menu.Item>
    {rename}
    <Menu.Item className={menuItem + ' gap-2'} onClick={() => { location.href = discussion }}>
      <MessageCircle size={16} />Open discussion
    </Menu.Item>
    {!local && <Menu.Item className={menuItem + ' gap-2'} onClick={() => { location.href = '/api' + artifact + '/export' }}>
      <Download size={16} />Download HTML
    </Menu.Item>}
    {remove}
    <div className="border-0 border-t border-solid border-border px-2.5 py-2 text-xs text-muted">
      <div title={item.revision}>Revision {item.revision.slice(0, 8)}</div>
      <div title={item.review}>Review {item.review.slice(0, 8)}</div>
    </div>
  </>
}

import { Menu } from '@base-ui/react/menu'
import { Download, Eye, FileText, MessageCircle, Pencil } from 'lucide-react'
import { DeleteResourceItem, type DeleteResource } from '../ui/delete-resource'
import { menuItem, menuPopup } from '../ui/menu'
import { buttonClass, Icon } from '../ui/review-controls'
import { ArtifactThumbnail } from './artifact-thumbnail'
import type { ReviewSummary } from './catalog-app'

const local = document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'local'

export function formatTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000)
  if (minutes >= 0 && minutes < 60) return minutes ? minutes + ' min ago' : 'Just now'
  if (minutes >= 60 && minutes < 1440) return Math.floor(minutes / 60) + ' hr ago'
  if (minutes >= 1440 && minutes < 2880) return 'Yesterday'
  if (minutes >= 2880 && minutes < 10080) return Math.floor(minutes / 1440) + ' days ago'
  return date.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  })
}

export function ArtifactItem({ item, view, onDelete, onRename }: {
  item: ReviewSummary, onDelete: (resource: DeleteResource) => void, onRename: (resource: DeleteResource) => void,
  view: 'gallery' | 'list' | 'reviews',
}) {
  const { review, revision, title, open_threads: open, total_threads: total } = item
  const id = encodeURIComponent(review)
  const artifact = '/reviews/' + id
  const discussion = artifact + '?threads=' + (open || !total ? 'open' : 'resolved')
  const resource: DeleteResource = { kind: 'artifact', id: review, title }
  const reviews = view === 'reviews'
  return <li className="catalog-work">
    <div className="catalog-open">
      <ArtifactThumbnail key={revision} review={review} revision={revision} />
      <a className="catalog-title" href={reviews ? discussion : artifact}>{title}</a>
      {reviews && item.latest_message && <span className="catalog-summary">{item.latest_message}</span>}
    </div>
    <div className="catalog-foot">
      <span className="catalog-badges">
        <FileText size={14} strokeWidth={1.6} aria-hidden />
        <span>HTML artifact · v{item.version} · <time dateTime={item.updated_at} title={item.updated_at}>{formatTime(item.updated_at)}</time></span>
      </span>
      {reviews && <a className="catalog-action text-muted" href={artifact} aria-label={'View artifact ' + title}>
        <Eye size={14} strokeWidth={1.6} /><span className="max-sm:hidden">Artifact</span>
      </a>}
      <a className="catalog-action text-[var(--margin-rust)]" href={discussion}
        aria-label={title + ', ' + open + ' open threads, ' + total + ' total'}>
        <MessageCircle size={13} strokeWidth={1.6} />{open ? open + ' open' : total ? 'Resolved' : '0'}
      </a>
    </div>
    <Menu.Root>
      <Menu.Trigger aria-label={'Options for ' + title} className={buttonClass + ' catalog-dots'}>
        <Icon name="more" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-20">
          <Menu.Popup className={menuPopup}>
            <Menu.Item className={menuItem + ' gap-2'} onClick={() => { location.href = artifact }}>
              <Eye size={16} />View artifact
            </Menu.Item>
            {item.can_delete && <Menu.Item className={menuItem + ' gap-2'} onClick={() => onRename(resource)}>
              <Pencil size={16} />Rename
            </Menu.Item>}
            <Menu.Item className={menuItem + ' gap-2'} onClick={() => { location.href = discussion }}>
              <MessageCircle size={16} />Open discussion
            </Menu.Item>
            {!local && <Menu.Item className={menuItem + ' gap-2'} onClick={() => { location.href = '/api' + artifact + '/export' }}>
              <Download size={16} />Download HTML
            </Menu.Item>}
            {item.can_delete && <DeleteResourceItem kind="artifact" onClick={() => onDelete(resource)} />}
            <div className="border-0 border-t border-solid border-border px-2.5 py-2 text-xs text-muted">
              <div title={revision}>Revision {revision.slice(0, 8)}</div>
              <div title={review}>Review {review.slice(0, 8)}</div>
            </div>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  </li>
}

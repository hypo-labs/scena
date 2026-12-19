import { Menu } from '@base-ui/react/menu'
import { Download, Eye, MessageCircle } from 'lucide-react'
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
  return date.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  })
}

export function ArtifactItem({ item, view, onDelete }: { item: ReviewSummary, onDelete: (resource: DeleteResource) => void, view: 'gallery' | 'list' | 'reviews' }) {
  const { review, revision, title, open_threads: open, total_threads: total } = item
  const id = encodeURIComponent(review)
  const artifact = '/reviews/' + id
  const discussion = artifact + '?threads=' + (open || !total ? 'open' : 'resolved')
  const reviews = view === 'reviews'
  return <li className="catalog-work relative grid min-w-0 items-center">
    {view === 'gallery' && <ArtifactThumbnail key={revision} review={review} revision={revision} />}
    <div className="min-w-0">
      <a className="catalog-title block text-[1.0625rem] leading-snug font-[650] tracking-[-.015em] text-inherit no-underline [overflow-wrap:anywhere]"
        href={reviews ? discussion : artifact}>{title}</a>
      <div className="mt-0.5 truncate text-[.8125rem] text-muted">
        {reviews && item.latest_message
          ? <span className="text-[.9375rem]">{item.latest_message}</span>
          : <>v{item.version} · <time dateTime={item.updated_at} title={item.updated_at}>{formatTime(item.updated_at)}</time></>}
      </div>
    </div>
    {reviews && <a className="catalog-action text-muted" href={artifact} aria-label={'View artifact ' + title}>
      <Eye size={16} strokeWidth={1.6} /><span className="max-sm:hidden">Artifact</span>
    </a>}
    <a className={'catalog-action ' + (open ? 'text-[var(--margin-rust)]' : 'text-muted')} href={discussion}
      aria-label={title + ', ' + open + ' open threads, ' + total + ' total'}>
      <MessageCircle size={16} strokeWidth={1.6} />{open ? open + ' open' : total ? 'Resolved' : '0'}
    </a>
    <Menu.Root>
      <Menu.Trigger aria-label={'Options for ' + title} className={buttonClass + ' relative grid place-items-center px-0'}>
        <Icon name="more" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-20">
          <Menu.Popup className={menuPopup}>
            <Menu.Item className={menuItem + ' gap-2'} onClick={() => { location.href = artifact }}>
              <Eye size={16} />View artifact
            </Menu.Item>
            {!local && <Menu.Item className={menuItem + ' gap-2'} onClick={() => { location.href = '/api' + artifact + '/export' }}>
              <Download size={16} />Download HTML
            </Menu.Item>}
            {item.can_delete && <DeleteResourceItem kind="artifact" onClick={() => onDelete({ kind: 'artifact', id: review, title })} />}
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

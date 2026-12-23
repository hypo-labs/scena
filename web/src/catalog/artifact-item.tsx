import { memo } from 'react'
import { Eye, FileText, MessageCircle } from 'lucide-react'
import { CatalogTrigger } from './catalog-menu'
import { ArtifactThumbnail } from './artifact-thumbnail'
import type { ReviewSummary } from './catalog-app'

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const fullDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })

export function formatTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const minutes = Math.floor((Date.now() - date.getTime()) / 60000)
  if (minutes >= 0 && minutes < 60) return minutes ? minutes + ' min ago' : 'Just now'
  if (minutes >= 60 && minutes < 1440) return Math.floor(minutes / 60) + ' hr ago'
  if (minutes >= 1440 && minutes < 2880) return 'Yesterday'
  if (minutes >= 2880 && minutes < 10080) return Math.floor(minutes / 1440) + ' days ago'
  return (date.getFullYear() === new Date().getFullYear() ? shortDate : fullDate).format(date)
}

export const ArtifactItem = memo(function ArtifactItem({ item, view, time }: {
  item: ReviewSummary, view: 'gallery' | 'list' | 'reviews' | 'nested', time: string,
}) {
  const { review, revision, title, open_threads: open, total_threads: total } = item
  const id = encodeURIComponent(review)
  const artifact = '/reviews/' + id
  const discussion = artifact + '?threads=' + (open || !total ? 'open' : 'resolved')
  const reviews = view === 'reviews'
  return <li className="catalog-work">
    <div className="catalog-open">
      {view !== 'nested' && <ArtifactThumbnail key={revision} review={review} revision={revision} />}
      <a className="catalog-title" href={reviews ? discussion : artifact}>{title}</a>
      {reviews && item.latest_message && <span className="catalog-summary">{item.latest_message}</span>}
    </div>
    <div className="catalog-foot">
      <span className="catalog-badges">
        <FileText size={14} strokeWidth={1.6} aria-hidden />
        <span>HTML artifact</span>
        {item.owner_name && <>· <bdi className="catalog-owner" title={item.owner_name}>
          <span className="sr-only">Owner </span>{item.owner_name}
        </bdi></>}
        · <time dateTime={item.updated_at} title={item.updated_at}>{time}</time>
      </span>
      {reviews && <a className="catalog-action text-muted" href={artifact} aria-label={'View artifact ' + title}>
        <Eye size={14} strokeWidth={1.6} /><span className="max-sm:hidden">Artifact</span>
      </a>}
      <a className="catalog-action text-[var(--margin-rust)]" href={discussion}
        aria-label={title + ', ' + open + ' open threads, ' + total + ' total'}>
        <MessageCircle size={13} strokeWidth={1.6} />{open ? open + ' open' : total ? 'Resolved' : '0'}
      </a>
    </div>
    <CatalogTrigger item={item} />
  </li>
}, (a, b) => a.time === b.time && a.view === b.view &&
  a.item.review === b.item.review && a.item.revision === b.item.revision &&
  a.item.title === b.item.title && a.item.version === b.item.version && a.item.updated_at === b.item.updated_at &&
  a.item.owner_name === b.item.owner_name &&
  a.item.organization?.id === b.item.organization?.id && a.item.organization?.name === b.item.organization?.name &&
  a.item.latest_message === b.item.latest_message && a.item.open_threads === b.item.open_threads &&
  a.item.total_threads === b.item.total_threads)

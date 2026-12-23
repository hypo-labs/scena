import { ArrowLeft, Bell, Bot, CheckCheck, Settings2, X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatTime } from '../catalog/artifact-item'
import { ReviewButton } from '../ui/review-controls'
import { groupNotifications } from './feed'
import type { NotificationGroup, NotificationItem, NotificationSettings } from './feed'
import type { Notifications } from './use-notifications'
import './notifications.css'

const iconProps = { size: 16, className: 'touch:size-[18px]', strokeWidth: 1.7, 'aria-hidden': true } as const
const iconClass = 'inline-flex shrink-0 items-center justify-center px-0'

export function ReviewMuteButton({ notifications, review }: { notifications: Notifications, review: string }) {
  if (!notifications.feed) return null
  const muted = notifications.feed.muted.includes(review)
  const label = muted ? 'Unmute this review' : 'Mute this review'
  return <ReviewButton aria-label={label} title={label} aria-pressed={muted} disabled={notifications.pending}
    className="shrink-0 px-2 text-xs text-muted" onClick={() => void notifications.send({ action: 'mute', review, muted: !muted })}>
    {muted ? 'Unmute' : 'Mute'}
  </ReviewButton>
}

export function NotificationCenter({ notifications, review, onThread, container }: {
  notifications: Notifications, review?: string,
  onThread?: (item: NotificationItem) => void,
  container?: () => HTMLElement | null,
}) {
  const { feed, toastIds, pending, error, send, dismiss } = notifications
  const [view, setView] = useState<'feed' | 'settings'>()
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [position, setPosition] = useState({ top: 58, right: 12 })
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const id = useId()
  const expanded = !!view && !!feed
  const groups = groupNotifications(feed?.items ?? [])
  const count = groups.filter(group => group.unread).length
  const visible = groups.filter(group => !unreadOnly || group.unread)
  const banners = groupNotifications(feed?.items.filter(item => toastIds.includes(item.id)) ?? []).slice(0, 3)

  function positionPanel() {
    if (container) return
    const bounds = trigger.current?.getBoundingClientRect()
    if (!bounds) return
    setPosition({ top: Math.min(bounds.bottom + 7, Math.max(8, innerHeight - 300)), right: Math.max(8, window.innerWidth - bounds.right) })
  }
  function close() {
    setView(undefined)
    trigger.current?.focus({ preventScroll: true })
  }
  useLayoutEffect(() => {
    if (expanded) {
      positionPanel()
      heading.current?.focus({ preventScroll: true })
    }
  }, [expanded, view])
  useEffect(() => {
    if (!feed) setView(undefined)
  }, [!!feed])
  useEffect(() => {
    if (!expanded) return
    // A completed action can disable its focused button and move focus to body.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (view === 'settings') setView('feed')
      else close()
    }
    document.addEventListener('keydown', escape, true)
    const outside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || trigger.current?.contains(event.target) || panel.current?.contains(event.target)) return
      setView(undefined)
    }
    const blur = () => { if (document.activeElement instanceof HTMLIFrameElement) setView(undefined) }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('blur', blur)
    window.addEventListener('resize', positionPanel)
    return () => {
      document.removeEventListener('keydown', escape, true)
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('blur', blur)
      window.removeEventListener('resize', positionPanel)
    }
  }, [expanded, view])
  if (!feed) return null

  async function visit(group: NotificationGroup) {
    if (group.unread && !await send({ action: 'read', ids: group.ids, read: true })) return
    dismiss()
    setView(undefined)
    if (group.latest.review === review && onThread) onThread(group.latest)
    else location.assign('/reviews/' + encodeURIComponent(group.latest.review) + '?thread=' + encodeURIComponent(group.latest.thread))
  }

  return <>
    <ReviewButton ref={trigger} className={iconClass + ' notification-trigger relative size-10'}
      aria-label={`Notifications, ${count} unread`} aria-expanded={expanded} aria-haspopup="dialog"
      aria-controls={expanded ? id : undefined} title="Notifications" onClick={() => {
        dismiss()
        if (expanded) setView(undefined)
        else setView('feed')
      }}>
      <Bell {...iconProps} />
      {count > 0 && <span aria-hidden="true" className="notification-count">{count}</span>}
    </ReviewButton>
    {expanded && createPortal(<aside id={id} ref={panel} data-ui data-review-occluder role="dialog" aria-labelledby={id + '-heading'}
      className="notification-center" style={container ? undefined : { ...position, maxHeight: `calc(100dvh - ${position.top + 8}px - env(safe-area-inset-bottom))` }}>
      <header className="notification-header">
        {view === 'settings' && <ReviewButton className={iconClass} aria-label="Back to notifications" onClick={() => setView('feed')}>
          <ArrowLeft {...iconProps} />
        </ReviewButton>}
        <h2 className="inbox-heading m-0 flex-1 outline-none" ref={heading} tabIndex={-1} id={id + '-heading'}>{view === 'settings' ? 'Notification settings' : 'Notifications'}</h2>
        {view === 'feed' && <ReviewButton className={iconClass} aria-label="Notification settings" title="Notification settings" onClick={() => setView('settings')}>
          <Settings2 {...iconProps} />
        </ReviewButton>}
        <ReviewButton className={iconClass} aria-label="Close notifications" onClick={close}><X {...iconProps} /></ReviewButton>
      </header>
      {error && <p role="alert" className="mx-5 my-1 text-sm text-[var(--margin-rust)]">{error}</p>}
      {view === 'settings' ? <Preferences notifications={notifications} review={review} /> : <>
        <div className="flex items-center gap-3 border-0 border-b border-solid border-border px-5" role="group" aria-label="Notification filter">
          <ReviewButton className="inbox-filter rounded-b-none px-1" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}>All</ReviewButton>
          <ReviewButton className="inbox-filter rounded-b-none px-1" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}>Unread{count ? ` (${count})` : ''}</ReviewButton>
          <ReviewButton className="ml-auto text-sm text-muted" disabled={!count || pending}
            onClick={() => void send({ action: 'read', ids: feed.items.filter(item => !item.read).map(item => item.id), read: true })}>
            Mark all as read
          </ReviewButton>
        </div>
        <div className="notification-feed" aria-label="Notification history">
          {visible.length ? visible.map((group, index) => {
            const day = dateLabel(group.latest.at)
            const previous = visible[index - 1]
            return <div key={group.latest.id}>
              {(!previous || dateLabel(previous.latest.at) !== day) && <h3>{day}</h3>}
              <NotificationRow group={group} pending={pending} onOpen={() => void visit(group)}
                onMark={() => void send({ action: 'read', ids: group.ids, read: group.unread })} />
            </div>
          }) : <div className="notification-empty">
            <CheckCheck {...iconProps} />
            <h3>All caught up</h3>
            <p>{unreadOnly ? 'You have no unread notifications.' : 'New comments and replies will appear here.'}</p>
          </div>}
        </div>
      </>}
    </aside>, container?.() ?? document.body)}
    {!expanded && !!banners.length && createPortal(<div className="notification-banners" data-ui role="region" aria-label="New notifications"
      style={container ? undefined : { top: position.top + 8, right: position.right }} ref={element => {
        if (element && !container && trigger.current) {
          const bounds = trigger.current.getBoundingClientRect()
          element.style.top = `${bounds.bottom + 15}px`
          element.style.right = `${Math.max(8, innerWidth - bounds.right)}px`
        }
      }}>
      {banners.map(group => <div className="notification-banner" key={group.latest.id} role="status">
        <NotificationRow group={group} pending={pending} onOpen={() => void visit(group)} />
        <ReviewButton className={iconClass + ' notification-dismiss'} aria-label="Dismiss notification"
          onClick={() => dismiss(group.ids)}><X {...iconProps} /></ReviewButton>
      </div>)}
    </div>, container?.() ?? document.body)}
  </>
}

function dateLabel(iso: string) {
  const date = new Date(iso)
  const today = new Date()
  if (date.toDateString() === today.toDateString()) return 'Today'
  today.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return 'Yesterday'
  return new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) }).format(date)
}

function NotificationRow({ group, pending, onOpen, onMark }: {
  group: NotificationGroup, pending: boolean, onOpen: () => void, onMark?: () => void,
}) {
  const { latest, unread, ids, allReplies } = group
  const grouped = ids.length > 1
  const initials = latest.actor.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase()
  return <div className="notification-row" data-unread={unread}>
    <span className="notification-avatar" data-agent={latest.agent} aria-hidden="true">
      {latest.agent ? <Bot {...iconProps} /> : initials || '?'}
    </span>
    <button type="button" className="notification-item" disabled={pending} onClick={onOpen}>
      <span className="notification-by">
        <span><b>{grouped ? `${ids.length} ${allReplies ? 'replies' : 'messages'}` : latest.actor}</b>{grouped ? '' : latest.reply ? ' replied' : ' commented'}</span>
        <time dateTime={latest.at}>{formatTime(latest.at)}</time>
      </span>
      <span className="notification-excerpt">{grouped ? latest.actor + ': ' : ''}{latest.body}</span>
      <span className="notification-place">{latest.title}{latest.target ? ' · ' + latest.target : ''}</span>
    </button>
    {onMark && <ReviewButton className="notification-mark inline-flex items-center justify-center" disabled={pending}
      aria-label={unread ? 'Mark as read' : 'Mark as unread'} title={unread ? 'Mark as read' : 'Mark as unread'} onClick={onMark}>
      <span className="notification-dot" aria-hidden="true" />
    </ReviewButton>}
  </div>
}

const settingsRows: { key: keyof NotificationSettings, title: string, hint: string }[] = [
  { key: 'web_toasts', title: 'In-app banners', hint: 'Show a pop-up for new messages. Turn this off to keep updates in the bell only.' },
  { key: 'agent_replies', title: 'Agent replies', hint: 'Include replies from coding agents in your alerts.' },
  { key: 'system', title: 'System notifications', hint: 'Send alerts to your desktop when local Scena runs in the background. Off by default.' },
]

function Preferences({ notifications, review }: { notifications: Notifications, review?: string }) {
  const { feed, pending, send } = notifications
  const id = useId()
  if (!feed) return null
  const { scope, settings } = feed
  return <section className="notification-settings" aria-label="Notification preferences">
    {scope === 'review' && <p className="notification-settings-note">Open Home with <code>scena --local</code> to change global settings.</p>}
    {settingsRows.filter(row => scope !== 'hosted' || row.key !== 'system').map(row => <label key={row.key}>
      <span><strong>{row.title}</strong><small id={id + row.key}>{row.hint}</small></span>
      <input type="checkbox" role="switch" aria-label={row.title} aria-describedby={id + row.key} checked={settings[row.key]} disabled={pending || scope === 'review'}
        onChange={event => void send({ action: 'settings', settings: { [row.key]: event.target.checked } })} />
    </label>)}
    {review && <label>
      <span><strong>Mute this review</strong><small>Pause new notifications for this review.</small></span>
      <input type="checkbox" role="switch" aria-label="Mute this review" checked={feed.muted.includes(review)} disabled={pending}
        onChange={event => void send({ action: 'mute', review, muted: event.target.checked })} />
    </label>}
    {scope === 'home' && <>
      <details>
        <summary>Local configuration</summary>
        <p>Default configuration path: <code>~/.config/scena/config.json</code>. The path follows <code>SCENA_CONFIG</code> or an absolute <code>XDG_CONFIG_HOME</code> when set.</p>
        <pre><code>{JSON.stringify({ notifications: settings }, null, 2)}</code></pre>
        <p>On macOS, Scena uses <code>terminal-notifier</code> when installed, or native alerts. Linux uses the desktop notification service.</p>
      </details>
      <details>
        <summary>Manage with the Scena skill</summary>
        <p>Ask your agent to use the Scena skill to check or change your local preferences.</p>
        <blockquote>“Use the Scena skill to turn on system notifications. Keep my other settings.”</blockquote>
      </details>
    </>}
  </section>
}

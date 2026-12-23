import { isRecord } from '../preview/preview-protocol'

export type NotificationItem = {
  id: string
  review: string
  thread: string
  title: string
  target: string
  actor: string
  agent: boolean
  reply: boolean
  body: string
  at: string
  read: boolean
}
export type NotificationSettings = { web_toasts: boolean, agent_replies: boolean, system: boolean }
export type NotificationFeed = {
  server_ms: number
  items: NotificationItem[]
  muted: string[]
  settings: NotificationSettings
  scope: 'home' | 'review' | 'hosted'
}
export type NotificationAction = { action: 'list' } |
  { action: 'read', ids: string[], read: boolean } |
  { action: 'mute', review: string, muted: boolean } |
  { action: 'settings', settings: Partial<NotificationSettings> }

export const defaults: NotificationSettings = { web_toasts: true, agent_replies: true, system: false }

function validItem(value: unknown): value is NotificationItem {
  return isRecord(value) && typeof value.id === 'string' && typeof value.review === 'string' &&
    typeof value.thread === 'string' && typeof value.title === 'string' && typeof value.target === 'string' &&
    typeof value.actor === 'string' && typeof value.agent === 'boolean' && typeof value.reply === 'boolean' &&
    typeof value.body === 'string' && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at)) &&
    typeof value.read === 'boolean'
}
function validSettings(value: unknown): value is NotificationSettings {
  return isRecord(value) && typeof value.web_toasts === 'boolean' && typeof value.agent_replies === 'boolean' &&
    typeof value.system === 'boolean'
}
export function validFeed(value: unknown): value is NotificationFeed {
  return isRecord(value) && Number.isSafeInteger(value.server_ms) && Array.isArray(value.items) && value.items.every(validItem) &&
    Array.isArray(value.muted) && value.muted.every(id => typeof id === 'string') && validSettings(value.settings) &&
    (value.scope === 'home' || value.scope === 'review' || value.scope === 'hosted')
}

export type NotificationGroup = { latest: NotificationItem, ids: string[], unread: boolean, allReplies: boolean }

export function groupNotifications(items: NotificationItem[]): NotificationGroup[] {
  const groups: NotificationGroup[] = []
  const recent = new Map<string, NotificationGroup>()
  for (const item of items) {
    const key = item.review + '/' + item.thread
    const previous = recent.get(key)
    if (previous && Date.parse(previous.latest.at) - Date.parse(item.at) <= 60_000 &&
        new Date(previous.latest.at).toDateString() === new Date(item.at).toDateString()) {
      previous.ids.push(item.id)
      previous.unread ||= !item.read
      previous.allReplies &&= item.reply
    } else {
      const group = { latest: item, ids: [item.id], unread: !item.read, allReplies: item.reply }
      recent.set(key, group)
      groups.push(group)
    }
  }
  return groups
}

// Hosted preferences stay in this browser, scoped to the account. Save only
// message IDs and preference changes, including intervals when alerts were off.
// This preserves suppression even when the browser was closed during a mute.
type QuietInterval = { review: string | null, from: number, until: number | null }
const quietLimit = 256
type HostedPreferences = { read: string[], settings: NotificationSettings, quiet: QuietInterval[] }
export function loadPreferences(account: string): HostedPreferences {
  try {
    const value: unknown = JSON.parse(localStorage.getItem('scena/notifications:' + account) ?? 'null')
    if (isRecord(value) && Array.isArray(value.read) && value.read.every(id => typeof id === 'string') &&
        validSettings(value.settings) && Array.isArray(value.quiet) && value.quiet.length <= quietLimit && value.quiet.every(interval =>
          isRecord(interval) && (interval.review === null || typeof interval.review === 'string') &&
          Number.isSafeInteger(interval.from) && typeof interval.from === 'number' && interval.from >= 0 &&
          interval.from <= 253402300799999 && (interval.until === null || typeof interval.until === 'number' &&
            Number.isSafeInteger(interval.until) && interval.until >= interval.from && interval.until <= 253402300799999))) {
      return { read: value.read, settings: { ...value.settings, system: false }, quiet: value.quiet }
    }
  } catch {}
  return { read: [], settings: defaults, quiet: [] }
}
export function applyPreferences(feed: NotificationFeed, prefs: HostedPreferences): NotificationFeed {
  const read = new Set(prefs.read)
  return {
    ...feed,
    settings: prefs.settings,
    muted: prefs.quiet.flatMap(interval => interval.until === null && interval.review ? [interval.review] : []),
    items: feed.items.filter(item => !prefs.quiet.some(interval => {
      const at = Date.parse(item.at)
      return (interval.review === null ? item.agent : interval.review === item.review) &&
        at >= interval.from && (interval.until === null || at < interval.until)
    })).map(item => ({ ...item, read: read.has(item.id) })),
  }
}
export function changePreferences(prefs: HostedPreferences, action: NotificationAction, now: number): HostedPreferences {
  const next = { ...prefs }
  function silence(review: string | null, off: boolean) {
    const active = next.quiet.some(interval => interval.review === review && interval.until === null)
    if (off && !active) next.quiet = [...next.quiet, { review, from: now, until: null }]
    else if (!off && active) next.quiet = next.quiet.map(interval =>
      interval.review === review && interval.until === null ? { ...interval, until: Math.max(now, interval.from) } : interval)
  }
  if (action.action === 'read') {
    const read = new Set(next.read)
    for (const id of action.ids) {
      if (action.read) read.add(id)
      else read.delete(id)
    }
    next.read = [...read].slice(-2000)
  } else if (action.action === 'mute') silence(action.review, action.muted)
  else if (action.action === 'settings') {
    next.settings = { ...next.settings, ...action.settings, system: false }
    silence(null, !next.settings.agent_replies)
  }
  if (next.quiet.length > quietLimit) {
    const active = next.quiet.filter(interval => interval.until === null)
    if (active.length > quietLimit) throw Error('Too many muted reviews')
    const closed = next.quiet.filter(interval => interval.until !== null)
    // Keep active mutes and the most recent completed intervals within the API limit.
    next.quiet = [...closed.slice(Math.max(0, closed.length - (quietLimit - active.length))), ...active]
  }
  return next
}

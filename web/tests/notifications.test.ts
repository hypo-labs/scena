import { expect, test } from 'vitest'
import {
  applyPreferences, changePreferences, defaults, groupNotifications,
  type NotificationFeed, type NotificationItem,
} from '../src/notifications/feed'

const start = new Date(2026, 0, 5, 12).getTime()

function item(id: string, offset: number, overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id, review: 'review', thread: 'thread', title: 'Title', target: 'Paragraph',
    actor: 'Reviewer', agent: false, reply: true, body: id, read: false,
    at: new Date(start + offset).toISOString(), ...overrides,
  }
}

test('notification groups use a minute from the newest item and keep different reviews separate', () => {
  const latest = item('reply', 0, { read: true })
  const other = item('other', -100, { review: 'another' })
  const comment = item('comment', -60_000, { reply: false })
  const older = item('older', -60_001)
  expect(groupNotifications([latest, other, comment, older])).toEqual([
    { latest, ids: ['reply', 'comment'], unread: true, allReplies: false },
    { latest: other, ids: ['other'], unread: true, allReplies: true },
    { latest: older, ids: ['older'], unread: true, allReplies: true },
  ])
})

test('unmuting still hides messages from the muted interval, including when agent preferences overlap', () => {
  const feed: NotificationFeed = {
    scope: 'hosted', server_ms: start + 5000, muted: [], settings: defaults,
    items: [
      item('resumed', 3000, { agent: true }),
      item('agent', 2000, { agent: true }),
      item('human', 2000),
      item('other', 1000, { review: 'another' }),
      item('muted', 0),
      item('before', -1),
    ],
  }
  const muted = changePreferences({ read: [], settings: defaults, quiet: [] },
    { action: 'mute', review: 'review', muted: true }, start)
  const quiet = changePreferences(muted, { action: 'settings', settings: { agent_replies: false } }, start + 1000)
  const unmuted = changePreferences(quiet, { action: 'mute', review: 'review', muted: false }, start + 2000)
  const resumed = changePreferences(unmuted, { action: 'settings', settings: { agent_replies: true } }, start + 3000)
  const visible = applyPreferences(feed, resumed)
  expect(visible.items.map(entry => entry.id)).toEqual(['resumed', 'human', 'other', 'before'])
  expect(visible.muted).toEqual([])
  expect(applyPreferences(feed, muted).muted).toEqual(['review'])
})

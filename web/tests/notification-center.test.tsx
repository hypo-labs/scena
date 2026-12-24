// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defaults, type NotificationFeed } from '../src/notifications/feed'
import { NotificationCenter } from '../src/notifications/notification-center'
import { useNotifications } from '../src/notifications/use-notifications'

vi.hoisted(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))

const session = { user: { id: 'ada', name: 'Ada', email: null }, csrf_token: 'token' }
const feed: NotificationFeed = {
  scope: 'hosted', server_ms: Date.UTC(2026, 0, 5, 12), muted: [], settings: defaults,
  items: ['new', 'old'].map((id, index) => ({
    id, review: 'design', thread: 'heading', title: 'Design', target: 'Heading',
    actor: 'Lee', agent: false, reply: true, body: id, read: false,
    at: new Date(Date.UTC(2026, 0, 5, 12, 0, 30 - index)).toISOString(),
  })),
}

function Inbox({ account = session }: { account?: typeof session }) {
  const notifications = useNotifications({ enabled: true, session: account })
  return <NotificationCenter notifications={notifications} />
}

beforeEach(() => {
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('marking a group read persists both replies for this account across reload', async () => {
  const user = userEvent.setup()
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(feed)))
  const view = render(<Inbox />)
  await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }))
  await user.click(screen.getByRole('button', { name: 'Mark as read' }))
  expect(await screen.findByRole('button', { name: 'Mark as unread' })).toBeTruthy()
  view.unmount()

  const restored = render(<Inbox />)
  await user.click(await screen.findByRole('button', { name: 'Notifications, 0 unread' }))
  expect(screen.getByText('2 replies')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Mark as unread' })).toBeTruthy()
  restored.unmount()

  render(<Inbox account={{ user: { id: 'lee', name: 'Lee', email: null }, csrf_token: 'other' }} />)
  expect(await screen.findByRole('button', { name: 'Notifications, 1 unread' })).toBeTruthy()
})

test('a denied update closes the inbox and removes previously visible notifications', async () => {
  const user = userEvent.setup()
  vi.stubGlobal('fetch', vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(feed))
    .mockResolvedValueOnce(new Response(null, { status: 403 })))
  render(<Inbox />)
  await user.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }))
  await user.click(screen.getByRole('button', { name: 'Mark all as read' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: /Notifications/ })).toBeNull()
})

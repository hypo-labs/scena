// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const profile = { name: null, review_seen: false, canvas_seen: false }
const success = () => Response.json(profile)
const token = 'a'.repeat(64)
const path = '/reviews/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const fetcher = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.resetModules()
  fetcher.mockReset().mockResolvedValue(success())
  vi.stubGlobal('fetch', fetcher)
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  document.head.innerHTML = '<meta name="scena-access" content="local">'
  history.replaceState(null, '', path + '#' + token)
})

afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})

test('retries unsuccessful writes once, then reports a failure without storing the name by origin', async () => {
  const preferences = await import('../src/local-preferences')
  await preferences.preparePreferences()
  const listener = vi.fn()
  const unsubscribe = preferences.subscribePreferenceNotice(listener)
  fetcher.mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockRejectedValueOnce(new TypeError('Network unavailable'))

  expect(await preferences.rememberName('Ana')).toBe(false)
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(preferences.profileName()).toBe('Ana')
  expect(preferences.preferenceNotice()).toContain('Could not save your display name')
  expect(listener).toHaveBeenCalledOnce()
  expect(localStorage.length).toBe(0)
  unsubscribe()
})

test('retries a transient tour failure and leaves the notice empty on success', async () => {
  const preferences = await import('../src/local-preferences')
  await preferences.preparePreferences()
  fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }))
  expect(await preferences.rememberTour('review')).toBe(true)
  expect(fetcher).toHaveBeenCalledTimes(3)
  expect(preferences.profileTour('review')).toBe(true)
  expect(preferences.preferenceNotice()).toBe('')
})

test('serializes successive name changes through the retry of an earlier write', async () => {
  const preferences = await import('../src/local-preferences')
  await preferences.preparePreferences()
  let resolveFirst!: (value: Response) => void
  let resolveRetry!: (value: Response) => void
  const first = new Promise<Response>(resolve => { resolveFirst = resolve })
  const retry = new Promise<Response>(resolve => { resolveRetry = resolve })
  fetcher.mockReturnValueOnce(first).mockReturnValueOnce(retry)

  const earlier = preferences.rememberName('Ana')
  const later = preferences.rememberName('Ana Silva')
  expect(preferences.profileName()).toBe('Ana Silva')
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2))
  resolveFirst(new Response(null, { status: 503 }))
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3))
  resolveRetry(success())
  expect(await earlier).toBe(true)
  expect(await later).toBe(true)
  expect(fetcher.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
    'read', { name: 'Ana' }, { name: 'Ana' }, { name: 'Ana Silva' },
  ])
})

test('a failed local startup read does not fall back to origin-wide names', async () => {
  const preferences = await import('../src/local-preferences')
  localStorage.setItem('scena/display-name', 'Another profile')
  fetcher.mockRejectedValueOnce(new TypeError('Offline'))
  await expect(preferences.preparePreferences()).rejects.toThrow('Offline')
  expect(preferences.profileName()).toBeNull()
  await preferences.rememberName('Ana')
  expect(localStorage.getItem('scena/display-name')).toBe('Another profile')
})

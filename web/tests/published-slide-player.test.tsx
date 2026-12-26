// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />
import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'

// The player mounts itself on import. Observe its real root so each test can unmount it.
vi.mock('react-dom/client', { spy: true })

const id = 'c499ee94-4c8d-49f7-8339-2b0ee9d4b96d'
const token = 'a'.repeat(64)
const deck = { slides: [['opening', 'reveal'], ['closing']] }
const button = (name: string) => screen.getByRole('button', { name })
const read = vi.fn<typeof fetch>()

async function openPlayer(response: Response, fragment = '#' + token) {
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  vi.stubGlobal('matchMedia', () => new EventTarget())
  vi.stubGlobal('fetch', read.mockReset().mockResolvedValueOnce(response))
  history.replaceState(null, '', '/slides/' + id + fragment)
  document.body.appendChild(document.createElement('div')).id = 'root'
  await act(async () => { await import('../src/canvas/published-slide-player') })
}

afterEach(() => {
  act(() => vi.mocked(createRoot).mock.results.at(-1)?.value.unmount())
  document.body.replaceChildren()
  delete document.documentElement.dataset.theme
  history.replaceState(null, '', '/')
  sessionStorage.clear()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.resetModules()
})

test('viewers without download access can advance and revisit reveals across slides', async () => {
  const user = userEvent.setup()
  await openPlayer(Response.json({ deck, allow_download: false }))
  read.mockResolvedValue(new Response(null, { status: 204 }))
  expect(screen.queryByRole('button', { name: /Export/ })).toBeNull()
  expect(button('Back')).toHaveProperty('disabled', true)
  await user.click(button('Next'))
  expect(screen.getByRole('img', { name: 'Slide 1 of 2, reveal 2 of 2' }).getAttribute('src')).toBe('reveal')
  await user.keyboard('{ArrowRight}')
  expect(screen.getByRole('img').getAttribute('src')).toBe('closing')
  expect(button('Next')).toHaveProperty('disabled', true)
  await user.click(button('Back'))
  expect(screen.getByRole('img').getAttribute('src')).toBe('reveal')
  await user.click(button('Restart presentation'))
  expect(screen.getByRole('img').getAttribute('src')).toBe('opening')
})

test('a link without a token cannot reuse another presentation’s access', async () => {
  sessionStorage.setItem('scena/published-slides/other', token)
  await openPlayer(new Response(null, { status: 404 }), '')
  expect(read).toHaveBeenCalledExactlyOnceWith('/api/slides/' + id,
    expect.objectContaining({ headers: { 'X-Scena-Slides': '' } }))
  expect(screen.getByRole('status').textContent).toContain('unavailable')
  expect(screen.queryByRole('navigation')).toBeNull()
})

test('revoking the link blocks export immediately and removes the presentation on the next status check', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await openPlayer(Response.json({ deck, allow_download: true }))
  expect(location.hash).toBe('')
  expect(sessionStorage.getItem('scena/published-slides/' + id)).toBe(token)
  const options = expect.objectContaining({ credentials: 'omit', cache: 'no-store', headers: { 'X-Scena-Slides': token } })
  expect(read).toHaveBeenCalledExactlyOnceWith('/api/slides/' + id, options)
  read.mockResolvedValue(new Response(null, { status: 404 }))
  await act(async () => { fireEvent.click(button('Export PDF')) })
  expect(read).toHaveBeenLastCalledWith('/api/slides/' + id + '/status', options)
  expect(screen.getByRole('alert').textContent).toContain('no longer available')
  await act(async () => { await vi.advanceTimersByTimeAsync(3000) })
  expect(read).toHaveBeenNthCalledWith(3, '/api/slides/' + id + '/status', options)
  expect(screen.getByRole('status').textContent).toContain('unavailable')
  expect(screen.queryByRole('img')).toBeNull()
  expect(screen.queryByRole('navigation')).toBeNull()
})

test('export rechecks access after preparing the final reveal of each slide', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const decoded: string[] = []
  vi.stubGlobal('Image', class {
    src = ''
    naturalWidth = 800
    naturalHeight = 600
    async decode() { decoded.push(this.src) }
  })
  await openPlayer(Response.json({ deck, allow_download: true }))
  read.mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
  await act(async () => { fireEvent.click(button('Export PPTX')) })
  expect(decoded).toEqual(['reveal', 'closing'])
  expect(read.mock.calls.map(([url]) => url)).toEqual([
    '/api/slides/' + id, '/api/slides/' + id + '/status', '/api/slides/' + id + '/status',
  ])
  expect(screen.getByRole('alert').textContent).toContain('no longer available')
})

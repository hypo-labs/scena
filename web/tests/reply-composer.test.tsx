// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import type { ReviewWriter } from '../src/review/use-review'
import { ReplyComposer, useReplyComposer } from '../src/threads/reply-composer'

// The review theme reads the system preference at module initialization.
vi.hoisted(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))
afterAll(() => vi.unstubAllGlobals())

afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

function Thread({ write }: { write: ReviewWriter }) {
  const composer = useReplyComposer({
    scope: 'review', persist: true, canWrite: true, name: 'Reviewer', write,
    refresh: async () => {}, reportUnavailable: vi.fn(),
  })
  return <ReplyComposer composer={composer} thread="proposal" />
}

function receipt(body: string) {
  return Response.json({ id: 'reply', created_at: '2026-01-01T00:00:00Z', body })
}

const field = () => screen.getByRole('textbox', { name: 'Reply' })
const post = () => screen.getByRole('button', { name: 'Post reply' })

test('an unconfirmed reply reuses its attempt across reload and a rate-limited retry', async () => {
  const user = userEvent.setup()
  const write = vi.fn<ReviewWriter>()
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
    .mockResolvedValueOnce(receipt('Ship it'))
  const view = render(<Thread write={write} />)
  await user.type(field(), 'Ship it')
  await user.click(post())
  expect(screen.getByRole('status').textContent).toContain('unconfirmed')
  expect(write).toHaveBeenCalledWith('/threads/proposal/replies', {
    body: 'Ship it', name: 'Reviewer', attempt: expect.any(String),
  })

  view.unmount()
  render(<Thread write={write} />)
  expect(field()).toHaveProperty('value', 'Ship it')
  await user.click(screen.getByRole('button', { name: 'Retry reply' }))
  await user.click(screen.getByRole('button', { name: 'Retry reply' }))
  expect(write).toHaveBeenCalledTimes(3)
  expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
  expect(write.mock.calls[2]).toEqual(write.mock.calls[0])
  expect(screen.getByRole('status').textContent).toBe('Reply posted.')
  expect(field()).toHaveProperty('value', '')
})

test('a late receipt preserves edits and blocks duplicate submissions while pending', async () => {
  const user = userEvent.setup()
  let confirm = () => {}
  const pending = new Promise<Response>(resolve => { confirm = () => resolve(receipt('First')) })
  const write = vi.fn<ReviewWriter>().mockReturnValueOnce(pending).mockResolvedValueOnce(receipt('Second'))
  render(<Thread write={write} />)
  await user.type(field(), 'First')
  await user.click(post())
  await user.click(screen.getByRole('button', { name: 'Posting reply…' }))
  expect(write).toHaveBeenCalledTimes(1)
  await user.clear(field())
  await user.type(field(), 'Second')
  confirm()
  await screen.findByText('Reply posted.')
  expect(field()).toHaveProperty('value', 'Second')
  await user.click(post())
  expect(write).toHaveBeenCalledTimes(2)
  expect(write.mock.calls[1]?.[1]).toMatchObject({ body: 'Second' })
  expect(field()).toHaveProperty('value', '')
})

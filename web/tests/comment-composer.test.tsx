// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import type { ReviewWriter } from '../src/review/use-review'
import { CommentComposer, useCommentComposer, type Pick } from '../src/threads/comment-composer'

vi.hoisted(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))
afterAll(() => vi.unstubAllGlobals())
afterEach(() => {
  cleanup()
  sessionStorage.clear()
})

function selection(revision: string): Pick {
  return { revision, target: {
    anchor: 'title', label: 'Heading', quote: 'Title ' + revision, before: '', after: '', truncated: false,
  } }
}

function Review({ write, revision = 'v1' }: { write: ReviewWriter, revision?: string }) {
  const [pick, setPick] = useState<Pick | null>(selection(revision))
  const composer = useCommentComposer({
    write, pick, clearPick: () => setPick(null), scope: 'review', persist: true,
    canSendToAgent: true, onPosted: vi.fn(), refresh: async () => {}, reportUnavailable: vi.fn(),
  })
  return <CommentComposer composer={composer} scrollClass="" onPick={() => setPick(selection('v2'))} />
}

const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment' })
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })

test('a missing receipt locks the original comment, target and delivery choice across reload', async () => {
  const user = userEvent.setup()
  const write = vi.fn<ReviewWriter>()
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ thread: 'saved' }))
  const view = render(<Review write={write} />)
  await user.type(field(), 'Fix this')
  await user.click(screen.getByRole('checkbox', { name: 'Send to agent' }))
  await user.click(button('Post and send'))
  expect((await screen.findByRole('alert')).textContent).toMatch(/unconfirmed/)
  expect(write).toHaveBeenCalledWith('/threads', expect.objectContaining({
    ...selection('v1'), attempt: expect.any(String), body: 'Fix this', send_to_agent: true,
  }))

  view.unmount()
  render(<Review write={write} revision="v2" />)
  expect(field().readOnly).toBe(true)
  expect(screen.getByText('Title v1')).toBeTruthy()
  expect(screen.getByRole<HTMLInputElement>('checkbox').disabled).toBe(true)
  await user.click(button('Retry comment'))
  expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
  expect(field().value).toBe('')
  expect(field().readOnly).toBe(false)
})

test('a revision conflict keeps the draft but requires a new pick and attempt', async () => {
  const user = userEvent.setup()
  const write = vi.fn<ReviewWriter>()
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ thread: 'saved' }))
  render(<Review write={write} />)
  await user.type(field(), 'Keep{Shift>}{Enter}{/Shift}this')
  expect(write).not.toHaveBeenCalled()
  await user.keyboard('{Enter}')
  expect(button('Post comment').disabled).toBe(true)
  expect(field().value).toBe('Keep\nthis')
  await user.click(button('Pick a target'))
  await user.click(button('Post comment'))
  expect(write).toHaveBeenNthCalledWith(2, '/threads', expect.objectContaining({
    ...selection('v2'), body: 'Keep\nthis', attempt: expect.any(String),
  }))
  const attempts = write.mock.calls.map(([, payload]) => payload && 'attempt' in payload ? payload.attempt : null)
  expect(attempts[0]).toEqual(expect.any(String))
  expect(attempts[1]).not.toBe(attempts[0])
})

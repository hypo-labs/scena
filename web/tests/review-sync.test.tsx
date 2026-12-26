// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { BoardReviewSync } from '../src/review/board-review-sync'
import { type Snapshot, useReview } from '../src/review/use-review'

vi.hoisted(() => vi.stubGlobal('matchMedia', () => ({ matches: false })))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const snapshot: Snapshot = {
  review: 'proposal', revision: 'v2', version: 2, preview: '/preview/v2', source_status: 'available', threads: [],
}

function placements() {
  vi.useFakeTimers()
  const fetchReview = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(snapshot))
  vi.stubGlobal('fetch', fetchReview)
  const board = {
    id: 'canvas', review: snapshot.review, readKey: 'proposal', reads: new BoardReviewSync<Snapshot>(),
    priority: 'visible' as const, shared: false, active: false, capture: false, headers: () => ({}),
  }
  const mount = () => renderHook(() => useReview(() => {}, undefined, board)).result
  const first = mount()
  const second = mount()
  const poll = () => act(async () => { await vi.advanceTimersToNextTimerAsync() })
  return { first, second, fetchReview, poll }
}

test('placements reject mismatched and malformed snapshots and recover without reverting the revision', async () => {
  const { first, second, fetchReview, poll } = placements()
  await poll()
  expect(fetchReview).toHaveBeenCalledExactlyOnceWith('/api/reviews/proposal?board=canvas', expect.anything())
  expect(first.current.review).toEqual(snapshot)
  expect(second.current.review).toEqual(snapshot)

  const newer = { ...snapshot, version: 3, revision: 'v3', preview: '/preview/v3' }
  for (const invalid of [{ ...newer, review: 'other' }, { ...newer, preview: 'https://example.org/preview/v3' }]) {
    fetchReview.mockResolvedValueOnce(Response.json(invalid))
    await poll()
    expect(first.current.connection).toBe('Review unavailable')
    expect(second.current.review).toEqual(snapshot)
  }
  fetchReview.mockResolvedValueOnce(Response.json(newer)).mockResolvedValueOnce(Response.json(snapshot))
  await poll()
  expect(first.current.connection).toBe('')
  expect(second.current.review).toEqual(newer)
  await poll()
  expect(first.current.review).toEqual(newer)
  expect(second.current.review).toEqual(newer)
})

test('a late poll cannot restore a revoked review in either placement', async () => {
  const { first, second, fetchReview, poll } = placements()
  await poll()
  let finish = () => {}
  fetchReview.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(Response.json(snapshot))
  })).mockResolvedValueOnce(new Response(null, { status: 403 }))
  const pending = first.current.refresh()
  await act(async () => { await second.current.refresh() })
  expect(first.current.access).toBe('revoked')
  await act(async () => {
    finish()
    await pending
  })
  for (const placement of [first, second]) {
    expect(placement.current.review).toBeUndefined()
    expect(placement.current.access).toBe('revoked')
  }
})

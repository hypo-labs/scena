import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { BoardReviewSync, type ReviewRead } from '../src/review/board-review-sync'

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('placements share one poll at the highest visible priority until the last placement leaves', async () => {
  const sync = new BoardReviewSync<string>()
  const load = vi.fn().mockResolvedValue({ status: 'ready', snapshot: 'current' })
  const offscreen = sync.watch('id', load, vi.fn(), 'offscreen')
  sync.revalidate()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(load).not.toHaveBeenCalled()

  offscreen.prioritize('visible')
  const active = sync.watch('id', load, vi.fn(), 'active')
  await vi.advanceTimersByTimeAsync(0)
  expect(load).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1000)
  expect(load).toHaveBeenCalledTimes(2)
  active.stop()
  await vi.advanceTimersByTimeAsync(3999)
  expect(load).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(1)
  expect(load).toHaveBeenCalledTimes(3)
  offscreen.stop()
  expect(vi.getTimerCount()).toBe(0)
})

test('revalidation cancels the previous read and discards a late response after access loss', async () => {
  const sync = new BoardReviewSync<string>()
  const listener = vi.fn()
  let complete = () => {}
  const stale = new Promise<ReviewRead<string>>(resolve => {
    complete = () => resolve({ status: 'ready', snapshot: 'stale' })
  })
  const load = vi.fn<(signal: AbortSignal) => Promise<ReviewRead<string>>>()
    .mockReturnValueOnce(stale)
    .mockResolvedValueOnce({ status: 'denied' })
  const placement = sync.watch('id', load, listener, 'visible')
  const first = sync.refresh('id')
  const duplicate = sync.refresh('id')
  expect(load).toHaveBeenCalledTimes(1)
  await sync.refresh('id', true)
  expect(load.mock.calls[0]?.[0].aborted).toBe(true)
  complete()
  await Promise.all([first, duplicate])
  expect(listener).toHaveBeenCalledExactlyOnceWith({ status: 'denied' })
  placement.stop()
})

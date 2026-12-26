// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { type CanvasView, type CanvasVisit, readVisit, useCanvasHistory } from '../src/canvas/canvas-history'

const parent = '00000000-0000-4000-8000-000000000001'
const child = '00000000-0000-4000-8000-000000000002'
const view = { camera: { x: -300, y: 10, zoom: 2 }, selection: ['diagram'] }

afterEach(() => {
  cleanup()
  history.replaceState(null, '', '/')
})

function editor() {
  history.replaceState(null, '', '/boards/' + parent)
  const visit = readVisit(parent, 'alex')
  const views = new Map<string, CanvasView>()
  const navigate = vi.fn<(next: CanvasVisit) => void>()
  const { result } = renderHook(() =>
    useCanvasHistory(visit, navigate, views, 'Plan', view, true, false, false, () => false))
  return { result, navigate, visit }
}

test('a child opens only after every write settles and remembers the parent view for this account', () => {
  const { result, navigate } = editor()
  act(() => {
    result.current.trackWrite('pending')
    result.current.trackWrite('pending')
  })
  act(() => result.current.open(child))
  act(() => result.current.trackWrite('saved'))
  expect(navigate).not.toHaveBeenCalled()
  expect(location.pathname).toBe('/boards/' + parent)
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
  act(() => result.current.trackWrite('saved'))
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  expect(navigate).toHaveBeenCalledExactlyOnceWith(readVisit(child, 'alex'))
  expect(location.pathname).toBe('/boards/' + child)
  expect(readVisit(child, 'alex').parents).toEqual([{ id: parent, title: 'Plan', view }])
  expect(readVisit(child, 'another-account').parents).toEqual([])
})

test('a rejected save restores the departing visit after browser traversal and allows a fresh navigation', () => {
  const { result, navigate, visit } = editor()
  act(() => result.current.trackWrite('pending'))
  history.replaceState(null, '', '/boards/' + child)
  act(() => { window.dispatchEvent(new PopStateEvent('popstate')) })
  expect(navigate).not.toHaveBeenCalled()
  act(() => result.current.trackWrite('failed'))
  expect(navigate).not.toHaveBeenCalled()
  expect(location.pathname).toBe('/boards/' + parent)
  expect(readVisit(parent, 'alex')).toEqual({ ...visit, view })
  act(() => result.current.open(child))
  expect(navigate).toHaveBeenCalledOnce()
  expect(location.pathname).toBe('/boards/' + child)
})

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { isRecord, type Target } from '../src/preview/preview-protocol'
import { type MeasurementTarget, usePreviewBridge } from '../src/preview/use-preview-bridge'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const target: Target = {
  kind: 'range', tag: 'p', path: [1], label: 'Paragraph', quote: 'Update this',
  before: '', after: '', truncated: false,
}
const selection = { id: 1, boxes: [[12, 30, 100, 20]], input: 'pointer' }

function preview(targets: MeasurementTarget[] = []) {
  vi.useFakeTimers()
  const events = {
    onReset: vi.fn(), onBrowse: vi.fn(), onCapture: vi.fn(), onPick: vi.fn(), onObservation: vi.fn(),
  }
  const { result, rerender } = renderHook(items => usePreviewBridge('v1', items, events), { initialProps: targets })
  render(<iframe title="Artifact preview" ref={result.current.frame} />)
  const frame = result.current.frame.current
  if (!frame?.contentWindow) throw Error('Missing preview frame')
  const source = frame.contentWindow
  const sent = vi.spyOn(source, 'postMessage').mockImplementation(() => {})

  function command(type: string) {
    const data: unknown = sent.mock.lastCall?.[0]
    if (typeof data !== 'string') throw Error(`Missing ${type} command`)
    const message: unknown = JSON.parse(data)
    if (!isRecord(message)) throw Error('Invalid preview command')
    expect(message.type).toBe(type)
    return message
  }

  function load() {
    act(() => result.current.loaded())
    const { generation, document } = command('hello')
    return (message: object, sender: MessageEventInit = {}) => {
      const data = JSON.stringify({ generation, document, ...message })
      fireEvent(window, new MessageEvent('message', { data, source, origin: 'null', ...sender }))
    }
  }
  return { bridge: result, events, load, command, rerender }
}

test('a second load clears the selection and accepts only the new document in the same frame', () => {
  const { bridge, load } = preview()
  const first = load()
  first({ type: 'ready' })
  first({ type: 'selection', selection })
  expect(bridge.current.selection).toEqual(selection)

  const next = load()
  expect(bridge.current.selection).toBeNull()
  first({ type: 'ready' })
  next({ type: 'ready' }, { source: window })
  next({ type: 'ready' }, { origin: location.origin })
  expect(bridge.current.phase.state).toBe('loading')
  next({ type: 'ready' })
  first({ type: 'selection', selection })
  expect(bridge.current.phase.state).toBe('ready')
  expect(bridge.current.selection).toBeNull()
})

test('a late handshake cannot revive a timed-out preview after retry', () => {
  const { bridge, load } = preview()
  const previous = load()
  act(() => { vi.advanceTimersByTime(5000) })
  previous({ type: 'ready' })
  expect(bridge.current.phase.state).toBe('timeout')
  const generation = bridge.current.generation
  act(() => bridge.current.reload())
  const current = load()
  current({ type: 'ready', generation })
  expect(bridge.current.phase.state).toBe('loading')
  current({ type: 'ready' })
  act(() => { vi.advanceTimersByTime(5000) })
  expect(bridge.current.phase.state).toBe('ready')
})

test('only the latest mode acknowledgment enables picking an element', () => {
  const { bridge, load, command, events } = preview()
  const send = load()
  send({ type: 'ready' })
  act(() => bridge.current.changeMode('text'))
  const previous = command('mode')
  act(() => bridge.current.changeMode('element'))
  const current = command('mode')
  expect(current).toMatchObject({ inspect: true, text: false })
  const pick = { type: 'pick', target: { ...target, kind: 'element' } }
  send({ type: 'mode-applied', request: previous.request })
  send(pick)
  expect(events.onPick).not.toHaveBeenCalled()
  send({ type: 'mode-applied', request: current.request })
  send(pick)
  send({ type: 'browse' })
  send({ type: 'mode-applied', request: command('mode').request })
  send(pick)
  expect(events.onPick).toHaveBeenCalledExactlyOnceWith(pick.target)
  expect(bridge.current.mode).toBe('browse')
})

test('a text capture applies once and only to the selection that requested it', () => {
  const { bridge, load, command, events } = preview()
  const send = load()
  send({ type: 'ready' })
  send({ type: 'selection', selection })
  act(() => bridge.current.captureSelection(selection.id))
  const first = command('capture-selection')
  send({ type: 'selection', selection: { ...selection, id: 2 } })
  send({ type: 'selection-captured', request: first.request, target })
  expect(events.onCapture).not.toHaveBeenCalled()
  act(() => bridge.current.captureSelection(2))
  const current = command('capture-selection')
  expect(current.id).toBe(2)
  const reply = { type: 'selection-captured', request: current.request, target }
  send(reply)
  send(reply)
  expect(events.onCapture).toHaveBeenCalledExactlyOnceWith(target, current.request)
})

test('a blocked resource clears the selection and cancels the pending comment target', () => {
  const { bridge, load, command, events } = preview()
  const send = load()
  send({ type: 'ready' })
  send({ type: 'selection', selection })
  act(() => bridge.current.captureSelection(selection.id))
  const { request } = command('capture-selection')
  const resource = 'https://example.org'
  send({ type: 'blocked', resource })
  send({ type: 'ready' })
  send({ type: 'selection-captured', request, target })
  expect(bridge.current.phase).toEqual({ state: 'blocked', resource })
  expect(bridge.current.selection).toBeNull()
  expect(events.onCapture).not.toHaveBeenCalled()
})

test('a late measurement cannot place a pin on a thread’s previous target', () => {
  const thread = { thread: 'comment', target, sameRevision: true }
  const { bridge, load, command, rerender } = preview([thread])
  const send = load()
  send({ type: 'ready' })
  act(() => { vi.advanceTimersByTime(0) })
  const previous = command('measure')
  rerender([{ ...thread, target: { ...target, quote: 'New paragraph' } }])
  act(() => { vi.advanceTimersByTime(0) })
  const current = command('measure')
  send({ type: 'geometry', request: previous.request, results: [{ status: 'attached', box: [0, 0, 32, 24] }] })
  expect(bridge.current.geometry.has(thread.thread)).toBe(false)
  const pin = { status: 'attached', box: [50, 60, 32, 24] }
  send({ type: 'geometry', request: current.request, results: [pin] })
  expect(bridge.current.geometry.get(thread.thread)).toEqual(pin)
})

// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Board, CanvasObject } from '../src/canvas/model'
import { useBoard } from '../src/canvas/use-board'

const shape: CanvasObject = { id: 'shape', kind: 'rect', x: 20, y: 20, w: 100, h: 60 }
const moved = { ...shape, x: 120 }
const other = { ...shape, id: 'other', y: 220 }
const background = '#eeeedd'
const canvas: Board = {
  id: 'canvas', title: 'Sketch', role: 'editor', context_key: 'sketch',
  version: 1, objects: [shape], presence: [], screenshots: [],
}

const request = vi.fn<typeof fetch>()

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  vi.stubGlobal('EventSource', class extends EventTarget {
    static OPEN = 1
    readyState = 1
    close() {}
  })
  request.mockReset().mockResolvedValueOnce(Response.json(canvas))
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => url === '/api/boards/canvas/presence'
    ? Promise.resolve(Response.json([])) : request(url, init))
})

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function openCanvas() {
  const view = renderHook(() => useBoard(canvas.id, false))
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  expect(view.result.current.board?.id).toBe(canvas.id)
  return view
}

function writes() {
  return request.mock.calls.flatMap(([, init]) => init?.method === 'POST' ? [JSON.parse(String(init.body))] : [])
}

test('undo and redo preserve independent remote changes after a version conflict', async () => {
  const { result } = await openCanvas()
  const remote = { ...canvas, version: 2, objects: [shape, other] }
  const saved = { ...remote, version: 3, objects: [moved, other], background }
  request.mockResolvedValueOnce(new Response(null, { status: 409 }))
    .mockResolvedValueOnce(Response.json(remote))
    .mockResolvedValueOnce(Response.json(saved))
    .mockResolvedValueOnce(Response.json({ ...remote, version: 4 }))
    .mockResolvedValueOnce(Response.json({ ...saved, version: 5 }))

  await act(async () => result.current.update([moved], [], true, background))
  expect(result.current.board).toEqual(saved)
  expect(result.current.history).toEqual({ undo: 1, redo: 0 })
  await act(async () => result.current.travel('undo'))
  expect(result.current.board).toEqual({ ...remote, version: 4 })
  expect(result.current.history).toEqual({ undo: 0, redo: 1 })
  await act(async () => result.current.travel('redo'))
  expect(result.current.board).toEqual({ ...saved, version: 5 })
  expect(result.current.pending).toBe(false)
  const change = { put: [moved], remove: [], background }
  expect(writes()).toEqual([
    { ...change, version: 1 }, { ...change, version: 2 },
    { version: 3, put: [shape], remove: [], background: '' },
    { ...change, version: 4 },
  ])
})

test('a remote change to one object prevents undoing any part of the edit', async () => {
  const { result } = await openCanvas()
  const saved = { ...canvas, version: 2, objects: [moved, other], background }
  const remote = { ...saved, version: 3, objects: [moved, { ...other, y: 420 }] }
  request.mockResolvedValueOnce(Response.json(saved)).mockResolvedValueOnce(Response.json(remote))
  await act(async () => result.current.update([moved, other], [], true, background))
  await act(async () => result.current.refresh())
  await act(async () => result.current.travel('undo'))
  expect(result.current.board).toEqual(remote)
  expect(result.current.notice).toContain('Someone changed these objects')
  expect(result.current.history).toEqual({ undo: 0, redo: 0 })
  expect(writes()).toHaveLength(1)
})

test('after a lost response, reopening the canvas retries only the unsaved drawing edit', async () => {
  const first = await openCanvas()
  request.mockRejectedValueOnce(new Error('Connection lost'))
  const recolored = { ...moved, color: '#883333' }
  await act(async () => {
    first.result.current.update([moved])
    first.result.current.update([recolored])
  })
  expect(first.result.current.pendingDrawing).toBe(true)
  expect(first.result.current.online).toBe(false)
  expect(first.result.current.board?.objects).toEqual([recolored])
  first.unmount()

  const saved = { ...canvas, version: 3, objects: [recolored] }
  request.mockResolvedValueOnce(Response.json({ ...canvas, version: 2, objects: [moved] }))
    .mockResolvedValueOnce(Response.json(saved))
  const { result } = await openCanvas()
  expect(result.current.board).toEqual(saved)
  expect(result.current.pendingDrawing).toBe(false)
  expect(result.current.drawingRecovery).toBe(0)
  expect(writes()).toEqual([
    { version: 1, put: [moved], remove: [] },
    { version: 2, put: [recolored], remove: [] },
  ])
})

test('edits follow a timeline across empty undo, redo, repeated moves and a new branch', async () => {
  const { result } = await openCanvas()
  let saved = canvas
  request.mockImplementation(async (_, init) => {
    const patch = JSON.parse(String(init?.body))
    saved = { ...saved, version: saved.version + 1, objects: patch.put }
    return Response.json(saved)
  })

  // Model the document as snapshots and a cursor, independent of the editor's inverse patches.
  const timeline = [shape.x]
  let cursor = 0
  let version = canvas.version
  for (const command of ['undo', 30, 40, 60, 'undo', 'undo', 'redo', 40, 'redo', 'undo', 'undo', 70,
    'redo', 'undo', 'undo', 'undo', 'undo', 'redo'] as const) {
    const before = timeline[cursor]
    if (typeof command === 'number') {
      if (before !== command) timeline.splice(++cursor, timeline.length, command)
      await act(async () => result.current.update([{ ...shape, x: command }]))
    } else {
      cursor = Math.max(0, Math.min(timeline.length - 1, cursor + (command === 'undo' ? -1 : 1)))
      await act(async () => result.current.travel(command))
    }
    if (timeline[cursor] !== before) version++
    expect(result.current.board?.objects, String(command)).toEqual([{ ...shape, x: timeline[cursor] }])
    expect(result.current.history).toEqual({ undo: cursor, redo: timeline.length - cursor - 1 })
    expect(result.current.notice).toBe('')
    expect(saved.version).toBe(version)
  }
})

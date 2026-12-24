// @vitest-environment jsdom
import { expect, test } from 'vitest'
import { previewMessage } from '../src/preview/preview-protocol'

const identity = { generation: 'frame-1', document: 'revision-1' }
const ready = { ...identity, type: 'ready' }

function receive(data: unknown, origin = 'null', source: Window | null = window) {
  const event = new MessageEvent('message', { data, origin, source })
  return previewMessage(event, window, identity.generation, identity.document)
}

test('accepts only the current sandboxed frame and document', () => {
  const data = JSON.stringify(ready)
  expect(receive(data)).toEqual(ready)
  expect(receive(data, 'https://example.org')).toBeNull()
  expect(receive(data, 'null', null)).toBeNull()
  expect(receive(JSON.stringify({ ...ready, generation: 'previous' }))).toBeNull()
  expect(receive(JSON.stringify({ ...ready, document: 'other' }))).toBeNull()
})

test('rejects malformed, oversized and unexpected payloads before dispatch', () => {
  expect(receive(ready)).toBeNull()
  expect(receive('{')).toBeNull()
  expect(receive(JSON.stringify({ ...ready, extra: 0 }))).toBeNull()
  const proposal = { ...identity, type: 'submit', request: 1, form: {} }
  expect(receive(JSON.stringify(proposal))).toEqual(proposal)
  expect(receive(JSON.stringify({ ...proposal, form: 'x'.repeat(32_769) }))).toBeNull()
})

test('range picks require nonblank text and a bounded DOM path', () => {
  const target = {
    kind: 'range', tag: 'p', path: [1, 2], label: 'Paragraph', quote: '📝'.repeat(2000),
    before: '', after: '', truncated: true,
  }
  const message = { ...identity, type: 'pick', target }
  expect(receive(JSON.stringify(message))).toEqual(message)
  for (const change of [{ quote: ' ' }, { quote: target.quote + 'x' }, { path: [0] }, { path: [1.5] },
    { path: Array(33).fill(1) }, { context: { before: '', after: '' } }]) {
    expect(receive(JSON.stringify({ ...message, target: { ...target, ...change } })), JSON.stringify(change)).toBeNull()
  }
})

test('geometry batches reject the whole update if any measurement contradicts its status', () => {
  const request = 'a51e28aa-aa5b-4d96-beac-fdaf3812e04b'
  const box = [0, 0, 20, 10]
  const attached = { status: 'attached', box, outline: [box] }
  const hidden = { status: 'hidden', box: null }
  const batch = { ...identity, type: 'geometry', request,
    results: [attached, hidden, { status: 'removed', box: null }, { ...attached, status: 'ambiguous' }] }
  expect(receive(JSON.stringify(batch))).toEqual(batch)
  for (const results of [
    [], [...batch.results, attached], [attached, { ...hidden, box }], [attached, { ...hidden, outline: [box] }],
    [attached, { ...attached, outline: [box, [0, 0, 0, 2]] }], [{ ...attached, box: [-1, 0, 10, 20] }],
  ]) {
    expect(receive(JSON.stringify({ ...batch, results })), JSON.stringify(results)).toBeNull()
  }
})

test('a touch selection can be cleared but cannot contain invisible or oversized rectangles', () => {
  const selection = { id: 1, input: 'touch', boxes: Array(64).fill([0, 0, 10, 20]) }
  const message = { ...identity, type: 'selection', selection }
  expect(receive(JSON.stringify(message))).toEqual(message)
  const clear = { ...message, selection: null }
  expect(receive(JSON.stringify(clear))).toEqual(clear)
  for (const change of [{ id: 0 }, { id: 1.5 }, { input: 'mouse' }, { boxes: [[0, 0, 1, -1]] },
    { boxes: [[0, 0, 1, 100_000_001]] }, { boxes: [...selection.boxes, [0, 0, 1, 1]] }]) {
    expect(receive(JSON.stringify({ ...message, selection: { ...selection, ...change } }))).toBeNull()
  }
})

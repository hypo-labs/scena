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

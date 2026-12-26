import { assert, expect, test } from 'vitest'
import { applyChanges, type CanvasObject, type Change, rebaseThread } from '../src/canvas/model'

const card: CanvasObject = { id: 'card', kind: 'artifact', review: 'review', x: 100, y: 200, w: 320, h: 180 }
const first = { id: 'first', name: 'Ada', text: 'Increase the contrast?' }
const reply = { id: 'reply', name: 'Lee', text: 'Done' }
const thread: CanvasObject = {
  id: 'thread', kind: 'thread', anchor: card.id, revision: 'v1', x: 40, y: 60, w: 0, h: 0, messages: [first],
}

function rebase(change: Change, current: CanvasObject, parent = card) {
  return rebaseThread(change, new Map([[current.id, current], [parent.id, parent]]))
}

function applyToThread(change: Change, current: CanvasObject) {
  const edit = rebase(change, current)
  assert(edit)
  const [updated] = applyChanges([current], [edit])
  assert(updated)
  return updated
}

test('a reply survives concurrent edits and a retry keeps the saved reply exactly once', () => {
  const other = { ...reply, id: 'other' }
  const edited = { ...first, text: 'Increase the label contrast?' }
  const current = { ...thread, x: 70, resolved: true, messages: [edited, other] }
  const append: Change = {
    id: thread.id, threadIntent: 'append', before: thread, after: { ...thread, messages: [first, reply] },
  }
  expect(rebase(append, current)).toEqual({
    ...append, before: current, after: { ...current, messages: [edited, other, reply] },
  })

  const saved = { ...current, messages: [edited, other, { ...reply, text: 'Fixed' }, { ...first, id: 'later' }] }
  expect(rebase(append, saved)).toEqual({ ...append, before: saved, after: saved })
})

test('a queued reply requires the earlier messages to still exist in order', () => {
  const before = { ...thread, messages: [first, reply] }
  const next = { ...first, id: 'next', text: 'Thanks' }
  const append: Change = {
    id: thread.id, threadIntent: 'append', before, after: { ...before, messages: [first, reply, next] },
  }
  const inserted = { ...first, id: 'inserted' }
  const current = { ...thread, messages: [first, inserted, reply] }
  expect(rebase(append, current)?.after?.messages).toEqual([first, inserted, reply, next])
  expect(rebase(append, { ...thread, messages: [inserted, reply] })).toBeUndefined()
  expect(rebase(append, { ...thread, messages: [reply, first] })).toBeUndefined()
})

const moved = { ...thread, x: 260, y: 140 }
const move: Change = { id: thread.id, threadIntent: 'move', before: thread, after: moved }

test('moving, resolving and undoing a move preserve concurrent replies', () => {
  const current = { ...thread, messages: [first, reply] }
  const positioned = applyToThread(move, current)
  expect(positioned).toEqual({ ...moved, messages: [first, reply] })
  const resolve: Change = {
    id: thread.id, threadIntent: 'resolve', before: thread, after: { ...thread, resolved: true },
  }
  const resolved = applyToThread(resolve, positioned)
  expect(resolved).toEqual({ ...positioned, resolved: true })
  const undo = { ...move, before: moved, after: thread }
  expect(applyToThread(undo, resolved)).toEqual({ ...current, resolved: true })
  expect(rebase(undo, { ...resolved, y: 20 })).toBeUndefined()
})

test('a pending move requires the same thread and revision and must fit the current card', () => {
  expect(rebase(move, { ...thread, messages: [{ ...first, id: 'replacement' }] })).toBeUndefined()
  expect(rebase(move, { ...thread, anchor: 'different' })).toBeUndefined()
  expect(rebase(move, { ...thread, revision: 'v2' })).toBeUndefined()
  expect(rebase(move, thread, { ...card, w: moved.x - 1 })).toBeUndefined()
  expect(rebase(move, thread, { ...card, h: moved.y - 1 })).toBeUndefined()
  expect(rebase(move, thread, { ...card, w: moved.x, h: moved.y })?.after).toEqual(moved)
})

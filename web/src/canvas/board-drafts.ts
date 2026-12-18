import { useRef, useState } from 'react'
import { isRecord } from '../preview/preview-protocol'
import type { Board, CanvasObject, Change } from './model'

type PendingPost = { thread: string, id: string, text: string }
type DraftTarget = CanvasObject | string[] | undefined
type Edit = { target: string, text: string, attempt?: string, selection?: string[] }
type Drafts = { edits: Edit[], recovered: string[], pending: PendingPost[] }
const empty: Drafts = { edits: [], recovered: [], pending: [] }

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function validPost(value: unknown): value is PendingPost {
  return isRecord(value) && typeof value.thread === 'string' && typeof value.id === 'string' && typeof value.text === 'string'
}

function read(key: string): Drafts {
  try {
    const data: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (strings(data)) return { ...empty, recovered: data }
    if (isRecord(data)) return {
      edits: Array.isArray(data.edits) ? data.edits.filter((edit): edit is Edit =>
        isRecord(edit) && typeof edit.target === 'string' && typeof edit.text === 'string' &&
        (edit.selection === undefined || strings(edit.selection))) : [],
      recovered: strings(data.recovered) ? data.recovered : [],
      pending: Array.isArray(data.pending) ? data.pending.filter(validPost) : [],
    }
  } catch { /* Keep drafts in memory when tab storage is unavailable. */ }
  return empty
}

function addedMessages({ before, after }: Change) {
  return after?.kind === 'thread' ? after.messages?.slice(before?.messages?.length ?? 0) ?? [] : []
}

export function confirmedCreation(change: Change, current?: CanvasObject) {
  const first = change.after?.messages?.[0]
  return !change.before && change.after?.kind === 'thread' && current?.kind === 'thread' && !!first?.id &&
    current.messages?.[0]?.id === first.id
}

// A new pin has no durable target. Never attach its draft to another pin.
// Include the first message identity so reusing a thread ID cannot redirect a reply.
function targetKey(thread?: DraftTarget) {
  if (Array.isArray(thread)) return JSON.stringify(['selection', thread])
  if (!thread) return ''
  const first = thread.messages?.[0]
  return JSON.stringify([thread.id, thread.anchor, first?.id ?? first?.text])
}

export function useBoardDrafts(key: string) {
  const [drafts, setDrafts] = useState(() => read(key))
  const current = useRef(drafts)
  const needsRestore = useRef(true)
  const unconfirmed = useRef(new Set<string>())

  function save(next: Drafts) {
    current.current = next
    setDrafts(next)
    try {
      if (next.recovered.length || next.pending.length || next.edits.length) sessionStorage.setItem(key, JSON.stringify(next))
      else sessionStorage.removeItem(key)
    } catch { /* Keep the in-memory copy when tab storage is unavailable. */ }
  }

  function edit(thread: DraftTarget, text: string, attempt?: string) {
    const target = targetKey(thread)
    const edits = current.current.edits.filter(entry => entry.target !== target)
    if (text) edits.push({ target, text, attempt, selection: Array.isArray(thread) ? thread : undefined })
    save({ ...current.current, edits })
  }

  function recoverOrphans(board: Board) {
    if (!current.current.edits.length) return
    const live = new Set(board.objects.filter(item => item.kind === 'thread').map(targetKey))
    if (current.current.edits.some(entry => entry.selection)) {
      const ids = new Set(board.objects.map(item => item.id))
      for (const { selection } of current.current.edits) {
        if (selection?.length && selection.every(id => ids.has(id))) live.add(targetKey(selection))
      }
    }
    if (!needsRestore.current) live.add('')
    const lost = current.current.edits.filter(entry => !live.has(entry.target))
    if (!lost.length) return
    save({ ...current.current, edits: current.current.edits.filter(entry => live.has(entry.target)),
      recovered: [...current.current.recovered, ...lost.map(entry => entry.text).filter(text => text.trim())] })
  }

  function track(patch: Change[]) {
    const added = patch.flatMap(change => addedMessages(change).flatMap(message =>
      message.id ? [{ thread: change.id, id: message.id, text: message.text }] : []))
    if (added.length) save({ ...current.current, pending: [...current.current.pending, ...added] })
  }

  function finish(patch: Change[], rejected = false) {
    const ids = new Set(patch.flatMap(change => addedMessages(change).map(message => message.id)))
    const pending = current.current.pending.filter(post => !ids.has(post.id))
    const text = rejected ? patch.flatMap(change => {
      const { before, after } = change
      if ((after?.kind === 'note' || after?.kind === 'text') && after.text && after.text !== before?.text) return [after.text]
      return addedMessages(change).map(message => message.text)
    }) : []
    if (pending.length !== current.current.pending.length || text.length) {
      save({ ...current.current, recovered: [...current.current.recovered, ...text], pending })
    }
  }

  function restore(board: Board) {
    if (!needsRestore.current) {
      for (const attempt of unconfirmed.current) {
        finishPin(attempt, board.objects.some(item => item.messages?.some(message => message.id === attempt)))
      }
      unconfirmed.current.clear()
      return
    }
    // The combined request UUID is also the public message ID. A reload
    // after a lost receipt must not offer the posted text as an unsent draft.
    if (current.current.edits.some(edit => edit.attempt)) {
      const threads = board.objects.filter(item => item.kind === 'thread')
      const edits = current.current.edits.filter(edit => !edit.attempt || !threads.some(thread =>
        (!edit.target || edit.selection || edit.target === targetKey(thread)) &&
        thread.messages?.some(message => message.id === edit.attempt && message.text === edit.text.trim())))
      if (edits.length !== current.current.edits.length) save({ ...current.current, edits })
    }
    recoverOrphans(board)
    needsRestore.current = false
    if (!current.current.pending.length) return
    const threads = new Map(board.objects.filter(object => object.kind === 'thread').map(object => [object.id, object.messages]))
    // Check the original message ID before exposing the text for manual recovery.
    const text = current.current.pending.flatMap(post =>
      (post.thread ? threads.get(post.thread) : [...threads.values()].flat())?.some(message => message?.id === post.id) ? [] : [post.text])
    save({ ...current.current, recovered: [...current.current.recovered, ...text], pending: [] })
  }

  function finishPin(id: string, accepted: boolean) {
    const pin = current.current.pending.find(post => !post.thread && post.id === id)
    if (pin) save({ ...current.current, pending: current.current.pending.filter(post => post !== pin),
      recovered: accepted ? current.current.recovered : [...current.current.recovered, pin.text] })
  }

  return {
    recovered: drafts.recovered, track, finish, restore, recoverOrphans, edit,
    parkPin(id: string, text: string, selection?: string[]) {
      save({ ...current.current, edits: current.current.edits.filter(edit => edit.target !== targetKey(selection)),
        pending: [...current.current.pending, { thread: '', id, text }] })
    },
    finishPin, checkPin: (id: string) => unconfirmed.current.add(id),
    clearSubmitted(thread: DraftTarget, attempt: string) {
      if (current.current.edits.some(entry => entry.target === targetKey(thread) && entry.attempt === attempt)) edit(thread, '')
    },
    readEdit: (thread?: DraftTarget) => drafts.edits.find(entry => entry.target === targetKey(thread))?.text ?? '',
    clear: () => {
      if (current.current.recovered.length || current.current.pending.length || current.current.edits.length) save(empty)
    },
    recover: (text: string) => save({ ...current.current, recovered: [...current.current.recovered, text] }),
    dismiss: () => save({ ...current.current, recovered: current.current.recovered.slice(1) }),
  }
}

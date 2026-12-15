import { useRef, useState } from 'react'
import { isRecord } from '../preview/preview-protocol'
import type { Board, CanvasObject, Change } from './model'

type PendingPost = { thread: string, id: string, text: string }
type Drafts = { recovered: string[], pending: PendingPost[] }
const empty: Drafts = { recovered: [], pending: [] }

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

export function useBoardDrafts(key: string) {
  const [drafts, setDrafts] = useState(() => read(key))
  const current = useRef(drafts)
  const needsRestore = useRef(true)

  function save(next: Drafts) {
    current.current = next
    setDrafts(next)
    try {
      if (next.recovered.length || next.pending.length) sessionStorage.setItem(key, JSON.stringify(next))
      else sessionStorage.removeItem(key)
    } catch { /* Keep the in-memory copy when tab storage is unavailable. */ }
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
      save({ recovered: [...current.current.recovered, ...text], pending })
    }
  }

  function restore(board: Board) {
    if (!needsRestore.current) return
    needsRestore.current = false
    if (!current.current.pending.length) return
    const threads = new Map(board.objects.filter(object => object.kind === 'thread').map(object => [object.id, object.messages]))
    // Check the original message ID before exposing the text for manual recovery.
    const text = current.current.pending.flatMap(post =>
      threads.get(post.thread)?.some(message => message.id === post.id) ? [] : [post.text])
    save({ recovered: [...current.current.recovered, ...text], pending: [] })
  }

  return {
    recovered: drafts.recovered, track, finish, restore,
    clear: () => {
      if (current.current.recovered.length || current.current.pending.length) save(empty)
    },
    recover: (text: string) => save({ ...current.current, recovered: [...current.current.recovered, text] }),
    dismiss: () => save({ ...current.current, recovered: current.current.recovered.slice(1) }),
  }
}

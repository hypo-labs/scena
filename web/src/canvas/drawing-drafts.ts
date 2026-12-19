import { isRecord } from '../preview/preview-protocol'
import { MAX_BOARD_OBJECTS, validBackground, validObject } from './model'
import type { BoardEdit, Change } from './model'

type DrawingDrafts = {
  version: number
  actor: string
  pending: BoardEdit[]
  conflicts: BoardEdit[]
}

export function drawingOnly(edit: BoardEdit) {
  // Replay the entire atomic patch or none of it. Discussion edits and
  // operations that alter discussions as a side effect stay in the existing
  // manual draft-recovery path.
  return edit.changes.every(change => !change.threadIntent &&
    change.before?.kind !== 'thread' && change.after?.kind !== 'thread')
}

function validChange(value: unknown): value is Change {
  return isRecord(value) && typeof value.id === 'string' && !value.threadIntent &&
    (value.before !== undefined || value.after !== undefined) &&
    (value.before === undefined || validObject(value.before) && value.before.id === value.id && value.before.kind !== 'thread') &&
    (value.after === undefined || validObject(value.after) && value.after.id === value.id && value.after.kind !== 'thread')
}

function validEdit(value: unknown): value is BoardEdit {
  return isRecord(value) && Array.isArray(value.changes) && value.changes.length <= MAX_BOARD_OBJECTS * 2 && value.changes.every(validChange) &&
    (value.background === undefined || isRecord(value.background) && validBackground(value.background.before) && validBackground(value.background.after)) &&
    (!!value.changes.length || !!value.background)
}

export function readDrawingDrafts(key: string, actor: string): DrawingDrafts | undefined {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(key) ?? 'null')
    if (isRecord(stored) && stored.actor === actor && Number.isSafeInteger(stored.version) && typeof stored.version === 'number' &&
      Array.isArray(stored.pending) && stored.pending.every(validEdit) && Array.isArray(stored.conflicts) && stored.conflicts.every(validEdit)) {
      return { version: stored.version, actor, pending: stored.pending, conflicts: stored.conflicts }
    }
  } catch { /* A malformed or unavailable session store cannot establish pending edits. */ }
}

export function saveDrawingDrafts(key: string, actor: string, version: number, pending: BoardEdit[], conflicts: BoardEdit[]) {
  try {
    pending = pending.filter(drawingOnly)
    if (pending.length || conflicts.length) sessionStorage.setItem(key, JSON.stringify({ version, actor, pending, conflicts }))
    else sessionStorage.removeItem(key)
    return true
  } catch { return false }
}

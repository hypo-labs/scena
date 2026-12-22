import { hostedWrite, type Session } from '../access/hosted-api'
import { authorHeaders } from '../author-key'
import { boardKey, credential, homeHeaders } from '../local-access'
import { boardReviewHeaders, local } from './share'
import { validBoard, validBoardId, type Board, type BoardEdit } from './model'
import { uploadImage } from './image-assets'
import type { StagedDrawing } from './interchange'

// One initial undo entry for a newly created, fully committed canvas. The
// first matching authoritative snapshot consumes it.
const initialImports = new Map<string, Board>()
export function initialImportEdit(board: Board): BoardEdit | undefined {
  const imported = initialImports.get(board.id)
  initialImports.delete(board.id)
  if (!imported || board.version !== imported.version || board.role !== 'editor') return
  return { changes: imported.objects.map(after => ({ id: after.id, after })), background: imported.background ? { before: '', after: imported.background } : undefined }
}

export async function materializeDrawing(staged: StagedDrawing, prepared: Map<string, Blob>, board: string, session?: Session, checkAccess?: () => void) {
  const digests = new Map<string, string>()
  for (const [id, png] of prepared) {
    checkAccess?.()
    digests.set(id, await uploadImage(board, session, png))
  }
  checkAccess?.()
  return staged.objects.map(object => object.image ? { ...object, image: digests.get(object.image)! } : object)
}

export async function createImportedBoard(title: string, organization: string | undefined, staged: StagedDrawing, prepared: Map<string, Blob>, session?: Session, checkAccess?: () => void) {
  function write(path: string, payload?: object, authorization?: Record<string, string>) {
    return session ? hostedWrite(path, session, payload) : fetch(path, {
      method: 'POST', headers: { ...authorHeaders(), ...authorization, ...(payload ? { 'Content-Type': 'application/json' } : {}) }, body: payload && JSON.stringify(payload), signal: AbortSignal.timeout(30_000),
    })
  }
  checkAccess?.()
  const created = await write('/api/boards', { title, organization_id: organization }, homeHeaders())
  if (!created.ok) throw Error('Could not create a new canvas. Check your organization and access.')
  const summary = await created.json()
  if (!validBoardId(summary.id)) throw Error('The new canvas response is invalid.')
  const path = '/api/boards/' + encodeURIComponent(summary.id)
  try {
    if (local) {
      const response = await fetch('/api/home/boards/' + encodeURIComponent(summary.id), {
        method: 'POST', headers: homeHeaders(), credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4000),
      })
      if (!response.ok) throw Error('Could not authorize the new canvas.')
      const token = await response.text()
      if (!credential.test(token)) throw Error('The new canvas key is invalid.')
      sessionStorage.setItem(boardKey(summary.id), token)
    }
    const objects = await materializeDrawing(staged, prepared, summary.id, session, checkAccess)
    const response = await write(path, { version: summary.version, put: objects, background: staged.background }, boardReviewHeaders(summary.id))
    if (!response.ok) throw Error('Could not save the imported drawing.')
    const board: unknown = await response.json()
    if (!validBoard(board) || board.id !== summary.id) throw Error('The imported canvas response is invalid.')
    initialImports.set(board.id, board)
    return board
  } catch {
    // A failed response can follow a committed edit or another editor's write.
    // Keep the new board available so the author can inspect or retry it.
    throw Error(`Could not confirm the import. Open the new canvas in Artifacts to check the result (${summary.id}).`)
  }
}

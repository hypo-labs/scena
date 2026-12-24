import { boardKey } from '../local-access'

const access = document.querySelector('meta[name="scena-access"]')?.getAttribute('content')
export const shared = access === 'board-share'
export const local = !access || access === 'local'
const boardPage = (shared || local) && location.pathname.match(/^\/boards\/([a-f0-9-]+)$/)?.[1]

// Keep the scoped credential out of subsequent navigation and clipboard copies.
export const draftStorageKey = (board: string, userId = '') => 'scena/drafts/boards/' + encodeURIComponent(board) + '/' + userId
export const drawingStorageKey = (board: string, userId = '') => draftStorageKey(board, userId) + '/drawing'
export const handoffPrefix = (board: string, userId?: string) => draftStorageKey(board, userId) + '/handoff/'
const fragment = location.hash.slice(1)
if (boardPage && /^[a-f0-9]{64}$/.test(fragment)) {
  const key = boardKey(boardPage)
  if (sessionStorage.getItem(key) !== fragment) {
    sessionStorage.removeItem(draftStorageKey(boardPage))
    sessionStorage.removeItem(drawingStorageKey(boardPage))
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(handoffPrefix(boardPage))) sessionStorage.removeItem(key)
    }
  }
  sessionStorage.setItem(key, fragment)
  history.replaceState(null, '', location.pathname + location.search)
}

export function shareHeaders(board: string): Record<string, string> {
  const token = shared && sessionStorage.getItem(boardKey(board))
  return token ? { 'X-Scena-Board': token } : {}
}

export function boardReviewHeaders(board: string, review?: string): Record<string, string> {
  if (!local) return shareHeaders(board)
  const token = sessionStorage.getItem(boardKey(board)) || (review && sessionStorage.getItem('/api/reviews/' + encodeURIComponent(review)))
  return token ? { Authorization: 'Bearer ' + token } : {}
}

// A second link can change only the fragment. Restart the editor so no pending
// operation, draft or selection carries over to the new capability.
if (boardPage) window.addEventListener('hashchange', () => {
  if (/^#[a-f0-9]{64}$/.test(location.hash)) location.reload()
})

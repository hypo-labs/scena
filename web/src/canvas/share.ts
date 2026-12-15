const access = document.querySelector('meta[name="scena-access"]')?.getAttribute('content')
export const shared = access === 'board-share'
export const local = !access || access === 'local'
const boardPage = (shared || local) && location.pathname.startsWith('/boards/')

// Keep the scoped credential out of subsequent navigation and clipboard copies.
const key = 'scena/board' + location.pathname
export const draftStorageKey = (userId = '') => 'scena/drafts' + location.pathname + '/' + userId
const fragment = location.hash.slice(1)
if (boardPage && /^[a-f0-9]{64}$/.test(fragment)) {
  if (sessionStorage.getItem(key) !== fragment) {
    sessionStorage.removeItem(draftStorageKey())
  }
  sessionStorage.setItem(key, fragment)
  history.replaceState(null, '', location.pathname + location.search)
}

export function shareHeaders(): Record<string, string> {
  const token = shared && sessionStorage.getItem(key)
  return token ? { 'X-Scena-Board': token } : {}
}

export function boardReviewHeaders(review?: string): Record<string, string> {
  if (!local) return shareHeaders()
  const token = sessionStorage.getItem(key) || (review && sessionStorage.getItem('/api/reviews/' + encodeURIComponent(review)))
  return token ? { Authorization: 'Bearer ' + token } : {}
}

// A second link can change only the fragment. Restart the editor so no pending
// operation, draft or selection carries over to the new capability.
if (boardPage) window.addEventListener('hashchange', () => {
  if (/^#[a-f0-9]{64}$/.test(location.hash)) location.reload()
})

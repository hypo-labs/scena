export const shared = document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'board-share'

// The capability stays in the URL fragment and goes only to the board API.
export function shareHeaders(): Record<string, string> {
  return shared ? { 'X-Scena-Board': location.hash.slice(1) } : {}
}

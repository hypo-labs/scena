export const homeKey = 'scena/local-home'
export const credential = /^[0-9a-f]{64}$/
export const boardKey = (id: string) => 'scena/board/boards/' + encodeURIComponent(id)

function readKey(key: string): string | null {
  if (document.querySelector('meta[name="scena-access"]')?.getAttribute('content') !== 'local') return null
  try {
    const value = sessionStorage.getItem(key)
    return value && credential.test(value) ? value : null
  } catch {
    return null
  }
}

export function homeHeaders(): Record<string, string> {
  const token = readKey(homeKey)
  return token ? { Authorization: 'Bearer ' + token } : {}
}

export function resourceHeaders(kind: 'artifact' | 'canvas', id: string): Record<string, string> {
  const home = homeHeaders()
  if (location.pathname === '/' && home.Authorization) return home
  const token = kind === 'canvas' ? readKey(boardKey(id)) : null
  return token ? { Authorization: 'Bearer ' + token } : home
}

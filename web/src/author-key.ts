import { requestId } from './request-id'

const storageKey = 'scena/author-key'
const authorKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
let authorKey: string | undefined

export function authorHeaders(): Record<string, string> {
  if (!authorKey) {
    try {
      const saved = localStorage.getItem(storageKey)
      authorKey = saved && authorKeyPattern.test(saved) ? saved : requestId()
      if (saved !== authorKey) localStorage.setItem(storageKey, authorKey)
    } catch {
      authorKey ??= requestId()
    }
  }
  return { 'X-Scena-Author': authorKey }
}

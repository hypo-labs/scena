import { useRef, useState } from 'react'

export const commentLimit = 8192

// The guest gateway can time out after a commit. Access and rate checks
// can also reject a retry before the store looks up its original receipt.
export function unconfirmedWrite(status: number, retry: boolean) {
  return status >= 500 || status === 408 || (retry && [401, 403, 404, 428, 429].includes(status))
}

export function useDraft<T>(name: string, parse: (value: unknown) => T, initial: T, persist = true) {
  const key = 'scena/drafts/' + name
  const [value, setValue] = useState(() => {
    if (!persist) return initial
    try { return parse(JSON.parse(sessionStorage.getItem(key) ?? 'null')) }
    catch { return initial }
  })
  const current = useRef(value)

  function update(change: (draft: T) => T) {
    const next = change(current.current)
    current.current = next
    setValue(next)
    if (persist) {
      try { sessionStorage.setItem(key, JSON.stringify(next)) } catch {}
    }
  }
  return [value, update] as const
}

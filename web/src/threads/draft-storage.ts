import { useRef, useState } from 'react'

export const commentLimit = 8192

export function useDraft<T>(name: string, parse: (value: unknown) => T, initial: T, persist = true) {
  // Browser Back can change the URL while this editor finishes a write.
  const [path] = useState(() => location.pathname)
  const key = 'scena/drafts/' + path + '/' + name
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

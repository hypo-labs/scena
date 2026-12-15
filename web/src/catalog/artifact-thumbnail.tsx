import { useEffect, useRef, useState } from 'react'
import { isRecord } from '../preview/preview-protocol'

const local = document.querySelector('meta[name="scena-access"]')?.getAttribute('content') === 'local'
const origin = local ? location.origin : document.querySelector('meta[name="scena-preview-origin"]')?.getAttribute('content')
const width = 1040

async function thumbnailUrl(review: string, revision: string, signal: AbortSignal) {
  const response = await fetch('/api/reviews/' + encodeURIComponent(review) + '/thumbnail', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), cache: 'no-store',
  })
  if (!response.ok) throw Error()
  const result: unknown = await response.json()
  if (!isRecord(result) || typeof result.url !== 'string') throw Error()
  const url = new URL(result.url, location.origin)
  if (url.origin !== origin || url.username || url.password || url.hash ||
      !url.pathname.startsWith('/preview/') || !url.pathname.endsWith('/' + revision)) throw Error()
  return url.href
}

// Keep the real HTML on the isolated preview origin. Discard offscreen frames
// and request a fresh, single-use ticket when an artifact comes back into view.
export function ArtifactThumbnail({ review, revision }: { review: string, revision: string }) {
  const container = useRef<HTMLDivElement>(null)
  const [src, setSrc] = useState<string | null>()
  useEffect(() => {
    const element = container.current!
    const sizing = new ResizeObserver(([entry]) => {
      if (entry) element.style.setProperty('--sheet-scale', String(entry.contentRect.width / width))
    })
    sizing.observe(element)
    let request: AbortController | undefined
    const visibility = new IntersectionObserver(([entry]) => {
      request?.abort()
      setSrc(undefined)
      if (!entry?.isIntersecting) return
      const controller = new AbortController()
      request = controller
      void thumbnailUrl(review, revision, controller.signal).then(url => {
        if (!controller.signal.aborted) setSrc(url)
      }).catch(() => {
        if (!controller.signal.aborted) setSrc(null)
      })
    })
    visibility.observe(element)
    return () => {
      request?.abort()
      sizing.disconnect()
      visibility.disconnect()
    }
  }, [review, revision])
  return <div ref={container} aria-hidden="true" inert
    className="catalog-sheet relative col-span-full grid aspect-[13/8] w-full place-items-center overflow-hidden rounded-surface bg-panel text-sm text-muted">
    {src === null && 'Preview unavailable'}
    {src && <iframe key={src} src={src} title="Artifact thumbnail" sandbox="allow-scripts"
      width={width} height={640} tabIndex={-1} referrerPolicy="no-referrer"
      className="pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-white" />}
  </div>
}

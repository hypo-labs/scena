import { useEffect, useEffectEvent, useState } from 'react'
import { ExternalLink, Maximize2, Play, Square } from 'lucide-react'
import { isRecord } from '../preview/preview-protocol'
import { usePreviewBridge } from '../preview/use-preview-bridge'
import type { Bounds, CanvasObject } from './model'
import { shareHeaders, shared } from './share'

const previewOrigin = document.querySelector('meta[name="scena-preview-origin"]')?.getAttribute('content') || location.origin
const idleEvents = {
  onReset: () => {},
  onBrowse: () => {},
  onPick: () => {},
  onObservation: () => {},
}
type Preview = { title?: string, revision: string, url: string }
export type ArtifactStatus = { phase: 'loading' | 'ready' | 'unavailable', revision?: string }

function reviewPreview(data: unknown, id: string): Preview | undefined {
  if (!isRecord(data) || data.review !== id || typeof data.revision !== 'string' ||
    typeof data.preview !== 'string' || data.source_status === 'unavailable') return
  const url = new URL(data.preview, location.origin)
  if (url.origin !== previewOrigin || url.username || url.password || url.hash || !url.pathname.startsWith('/preview/')) return
  return { url: url.href, revision: data.revision, title: typeof data.title === 'string' ? data.title : undefined }
}

export function ArtifactCard({ object, bounds, capture, liveEvents, active, selected, onActivate, onFocus, onPhase, children }: {
  object: CanvasObject
  bounds: Bounds
  capture: boolean
  liveEvents: boolean
  active: boolean
  selected: boolean
  onActivate: () => void
  onFocus: () => void
  onPhase: (id: string, status: ArtifactStatus) => void
  children?: React.ReactNode
}) {
  const [preview, setPreview] = useState<Preview>()
  const [unavailable, setUnavailable] = useState(!object.review)
  const bridge = usePreviewBridge(preview?.revision, [], idleEvents)
  const report = useEffectEvent(onPhase)
  const phase = unavailable || bridge.phase.state === 'timeout' || bridge.phase.state === 'blocked'
    ? 'unavailable' : preview && bridge.phase.state === 'ready' ? 'ready' : 'loading'
  useEffect(() => {
    report(object.id, { phase, revision: preview?.revision })
  }, [object.id, phase, preview?.revision])
  useEffect(() => {
    const review = object.review
    if (!review) return
    const controller = new AbortController()
    const api = '/api/reviews/' + encodeURIComponent(review)
    let running = false
    let requested = false
    async function refresh() {
      requested = true
      if (running) return
      running = true
      try {
        while (requested && !controller.signal.aborted) {
          requested = false
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
          const response = await fetch(api, { cache: 'no-store', headers: shareHeaders(), signal })
          if ([401, 403, 404].includes(response.status)) {
            setPreview(undefined)
            setUnavailable(true)
            return
          }
          if (!response.ok) throw Error('Preview unavailable')
          const next = reviewPreview(await response.json(), review!)
          setUnavailable(!next)
          setPreview(previous => next && previous?.revision === next.revision
            ? { ...previous, title: next.title } : next)
        }
      } catch {
        if (!controller.signal.aborted) setUnavailable(true)
      } finally {
        running = false
      }
    }
    let source: EventSource | undefined
    let timer: number | undefined
    if (!capture && liveEvents && !shared) {
      source = new EventSource(api + '/events')
      source.onmessage = refresh
      source.onopen = refresh
      source.addEventListener('access', refresh)
      source.addEventListener('revoked', refresh)
    }
    if (!capture) timer = window.setInterval(refresh, liveEvents && !shared ? 7500 : 2000)
    void refresh()
    return () => {
      controller.abort()
      source?.close()
      clearInterval(timer)
    }
  }, [capture, liveEvents, object.review])

  const title = preview?.title || object.text || 'HTML preview'
  const url = preview && new URL(preview.url)
  url?.searchParams.set('generation', bridge.generation)
  return <article className="canvas-object canvas-artifact" data-object={object.id} data-kind="artifact" data-review={object.review} data-revision={preview?.revision}
    data-selected={selected || undefined} data-active={active || undefined}
    style={{ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h }}>
    {!capture && <header className="canvas-artifact-label">
      <span title={title}>{title}</span>
      <button type="button" data-ui aria-label={active ? 'Exit preview' : 'Interact with preview'} title={active ? 'Exit preview' : 'Interact with preview'}
        disabled={!preview} aria-pressed={active} onClick={onActivate}>
        {active ? <Square /> : <Play />}
      </button>
      <button type="button" data-ui aria-label="Focus artifact" title="Focus artifact" disabled={!preview} onClick={onFocus}>
        <Maximize2 />
      </button>
      {object.review && !shared && <a data-ui href={'/reviews/' + encodeURIComponent(object.review)} target="_blank"
        rel="noopener noreferrer" aria-label="Open artifact review" title="Open artifact review"><ExternalLink /></a>}
    </header>}
    {url && <iframe key={bridge.generation} ref={bridge.frame} src={url.href} title={title} tabIndex={active ? 0 : -1}
      inert={!active} sandbox="allow-scripts" referrerPolicy="no-referrer" onLoad={bridge.loaded} />}
    {phase !== 'ready' && <div className="canvas-artifact-placeholder" role="status">
      {phase === 'loading' ? 'Loading preview…' : 'Preview unavailable'}
    </div>}
    {children}
  </article>
}

import { useEffect, useState } from 'react'
import { PanelsTopLeft } from 'lucide-react'
import { ArtifactThumbnail } from '../catalog/artifact-thumbnail'
import { isRecord } from '../preview/preview-protocol'

type Cover = { title: string, can_delete?: boolean } & ({ review: string, revision: string } | { review: null, revision: null })

async function readCover(board: string, signal: AbortSignal): Promise<Cover> {
  const response = await fetch('/api/boards/' + encodeURIComponent(board) + '/cover', {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]), cache: 'no-store',
  })
  if (!response.ok) throw Error()
  const data: unknown = await response.json()
  if (!isRecord(data) || typeof data.title !== 'string' || (data.can_delete !== undefined && typeof data.can_delete !== 'boolean')) throw Error()
  const { title, review, revision, can_delete } = data
  if (review === null && revision === null) return { title, review, revision, can_delete }
  if (typeof review !== 'string' || typeof revision !== 'string') throw Error()
  return { title, review, revision, can_delete }
}

// Share metadata between visible placements. Each thumbnail still needs its own preview ticket.
type Subscriber = (cover: Cover | null) => void
const visible = new Map<string, { subscribe: (listener: Subscriber) => () => void }>()

function watchCover(board: string) {
  const listeners = new Set<Subscriber>()
  let current: Cover | null | undefined
  let request: AbortController | undefined
  let timer: number

  async function refresh() {
    if (document.hidden || request) return
    clearTimeout(timer)
    const controller = new AbortController()
    request = controller
    const result = await readCover(board, controller.signal).catch(() => null)
    if (controller.signal.aborted) return
    request = undefined
    current = result
    for (const listener of listeners) listener(result)
    timer = window.setTimeout(refresh, 30000)
  }

  // Skip cards that only cross the viewport during a pan.
  timer = window.setTimeout(refresh, 120)
  window.addEventListener('focus', refresh)
  document.addEventListener('visibilitychange', refresh)
  const watcher = {
    subscribe(listener: Subscriber) {
      listeners.add(listener)
      if (current !== undefined) listener(current)
      return () => {
        listeners.delete(listener)
        if (listeners.size) return
        clearTimeout(timer)
        request?.abort()
        window.removeEventListener('focus', refresh)
        document.removeEventListener('visibilitychange', refresh)
        visible.delete(board)
      }
    },
  }
  visible.set(board, watcher)
  return watcher
}

export function useCanvasCover(board?: string) {
  const [result, setResult] = useState<{ board: string, cover: Cover | null }>()
  useEffect(() => board ? (visible.get(board) ?? watchCover(board)).subscribe(cover => setResult({ board, cover })) : undefined, [board])
  return result && result.board === board ? result.cover : undefined
}

export function CanvasCover({ cover, label, canDelete }: { cover?: Cover | null, label: boolean, canDelete: boolean }) {
  return <div className="pointer-events-none flex size-full flex-col overflow-hidden bg-panel">
    <div className="flex h-11 shrink-0 items-center gap-2 ps-3 font-semibold"
      style={{ paddingRight: `calc(${(label ? 84 : 48) + (canDelete ? 44 : 0)}px * var(--canvas-inverse-zoom))` }}>
      <PanelsTopLeft className="shrink-0 text-muted" size={18} aria-hidden="true" />
      <span className="truncate">{cover?.title ?? (cover === null ? 'Canvas unavailable' : 'Canvas')}</span>
    </div>
    <div className="min-h-0 flex-1 overflow-hidden bg-field text-muted">
      {cover?.review ? <ArtifactThumbnail review={cover.review} revision={cover.revision} /> :
        <div className="grid size-full place-content-center justify-items-center gap-2 text-sm">
          <PanelsTopLeft size={36} strokeWidth={1.25} aria-hidden="true" />
          {cover?.review === null && 'No cover artifact'}
        </div>}
    </div>
  </div>
}

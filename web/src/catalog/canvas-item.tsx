import { useEffect, useRef, useState } from 'react'
import { PanelsTopLeft } from 'lucide-react'
import { isRecord } from '../preview/preview-protocol'
import { ResourceMenu, type DeleteResource } from '../ui/delete-resource'
import { formatTime } from './artifact-item'

export type BoardSummary = { id: string, title: string, version: number, updated_at: string, can_delete?: boolean }

export function validBoard(value: unknown): value is BoardSummary {
  return isRecord(value) && typeof value.id === 'string' && typeof value.title === 'string' &&
    (value.can_delete === undefined || typeof value.can_delete === 'boolean') &&
    typeof value.version === 'number' && typeof value.updated_at === 'string'
}

type Box = { id: string, kind: string, x: number, y: number, w: number, h: number, anchor?: string }

// A spatial thumbnail never executes the HTML inside the board.
function CanvasMap({ board }: { board: BoardSummary }) {
  const ref = useRef<HTMLDivElement>(null)
  const [boxes, setBoxes] = useState<Box[]>([])
  useEffect(() => {
    const controller = new AbortController()
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return
      observer.disconnect()
      void fetch('/api/boards/' + encodeURIComponent(board.id), { signal: controller.signal })
        .then(async response => {
          if (!response.ok) return
          const data: {objects: Box[]} = await response.json()
          setBoxes(data.objects.filter(box => !box.anchor && box.kind !== 'connection'))
        }).catch(() => {})
    })
    observer.observe(ref.current!)
    return () => { controller.abort(); observer.disconnect() }
  }, [board.id, board.version])

  const left = Math.min(...boxes.map(box => box.x))
  const top = Math.min(...boxes.map(box => box.y))
  const width = Math.max(...boxes.map(box => box.x + box.w)) - left
  const height = Math.max(...boxes.map(box => box.y + box.h)) - top
  const pad = Math.max(width, height, 100) / 9
  return <div ref={ref} aria-hidden="true" className="catalog-sheet canvas-map relative col-span-full grid aspect-[13/8] w-full place-items-center overflow-hidden rounded-surface bg-panel text-muted">
    {boxes.length ? <svg className="absolute size-full"
      viewBox={[left - pad, top - pad, width + 2 * pad, height + 2 * pad].join(' ')}>
      {boxes.map(box => <rect key={box.id} x={box.x} y={box.y} width={Math.max(box.w, 2)} height={Math.max(box.h, 2)}
        fill={box.kind === 'artifact' ? 'var(--margin-paper)' : 'var(--margin-rust)'}
        fillOpacity={box.kind === 'artifact' ? 1 : .35} stroke="currentColor" vectorEffect="non-scaling-stroke" />)}
    </svg> : <PanelsTopLeft size={36} strokeWidth={1.25} />}
  </div>
}

export function CanvasItem({ board, gallery, onDelete }: { board: BoardSummary, gallery: boolean, onDelete: (resource: DeleteResource) => void }) {
  return <li className="catalog-work relative grid min-w-0 items-center">
    {gallery && <CanvasMap board={board} />}
    <div className="min-w-0">
      <a className="catalog-title block text-[1.0625rem] leading-snug font-[650] tracking-[-.015em] text-inherit no-underline [overflow-wrap:anywhere]"
        href={'/boards/' + encodeURIComponent(board.id)}>{board.title}</a>
      <div className="mt-0.5 truncate text-[.8125rem] text-muted">
        <time dateTime={board.updated_at} title={board.updated_at}>{formatTime(board.updated_at)}</time>
      </div>
    </div>
    <span className="inline-flex items-center gap-1.5 text-sm text-muted"><PanelsTopLeft aria-hidden="true" size={18} strokeWidth={1.55} />Canvas</span>
    {board.can_delete && <ResourceMenu resource={{ kind: 'canvas', id: board.id, title: board.title }} onDelete={onDelete} />}
  </li>
}

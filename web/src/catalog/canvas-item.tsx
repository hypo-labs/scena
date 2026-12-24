import { memo, useEffect, useRef, useState } from 'react'
import { MessageCircle, PanelsTopLeft } from 'lucide-react'
import { isRecord } from '../preview/preview-protocol'
import { CatalogTrigger } from './catalog-menu'
import { validCatalogOrganization, type CatalogOrganization } from './catalog-organization'
import { validBoard as validSnapshot, type Board, type CanvasObject } from '../canvas/model'
import { authenticated } from '../access/hosted-api'
import { layerOrder, line, clippedBounds, clippingFrame, worldBounds } from '../canvas/geometry'
import { Mark, markProps } from '../canvas/marks'

export type BoardSummary = {
  id: string, title: string, version: number, updated_at: string,
  created_by_me?: boolean, can_delete?: boolean, organization?: CatalogOrganization,
  open_threads?: number, total_threads?: number, context_key?: string,
}

export function validBoard(value: unknown): value is BoardSummary {
  return isRecord(value) && validCatalogOrganization(value.organization) && typeof value.id === 'string' && typeof value.title === 'string' &&
    (value.created_by_me === undefined || typeof value.created_by_me === 'boolean') &&
    (value.context_key === undefined || typeof value.context_key === 'string') &&
    (value.can_delete === undefined || typeof value.can_delete === 'boolean') &&
    (value.open_threads === undefined && value.total_threads === undefined ||
      typeof value.open_threads === 'number' && typeof value.total_threads === 'number' &&
      Number.isSafeInteger(value.open_threads) && Number.isSafeInteger(value.total_threads) &&
      value.open_threads >= 0 && value.open_threads <= value.total_threads) &&
    typeof value.version === 'number' && typeof value.updated_at === 'string'
}

function safeColor(color?: string) {
  return color && /^(?:#[\da-f]{3,8}|[a-z]+)$/i.test(color) ? color : undefined
}

// Use the same geometry and drawing primitives as the canvas. Embedded
// artifacts and links appear as cards, without loading their HTML.
function PreviewObject({ object, byId, board }: {
  object: CanvasObject, byId: Map<string, CanvasObject>, board: string,
}) {
  const { x, y, w, h } = worldBounds(object, byId)
  const color = safeColor(object.color) ?? 'var(--margin-action)'
  const mark = line(object) || ['draw', 'rect', 'ellipse', 'diamond'].includes(object.kind)
  if (line(object) || object.kind === 'draw') return <Mark {...markProps(object, byId)} />
  const text = object.text || (object.kind === 'artifact' ? 'HTML artifact' : object.kind === 'canvas' ? 'Canvas' : object.kind === 'embed' ? 'Link' : '')
  const font = object.font_size ?? (object.kind === 'frame' ? 14 : 20)
  const inset = object.kind === 'text' ? 0 : 12
  const maxChars = Math.max(1, Math.floor((w - inset * 2) / (font * .58)))
  const lines = text.split('\n').flatMap(part => {
    const chunks = []
    while (part.length > maxChars && chunks.length < 20) {
      const space = part.lastIndexOf(' ', maxChars)
      const end = space > 0 ? space : maxChars
      chunks.push(part.slice(0, end))
      part = part.slice(end).trimStart()
    }
    return [...chunks, part]
  }).slice(0, Math.max(1, Math.min(20, Math.floor((h - inset) / (font * 1.2)))))
  const crop = object.crop ?? { x: 0, y: 0, w: 1, h: 1 }
  const rotate = (object.angle ?? 0) * 180 / Math.PI
  const transform = `translate(${x + w / 2} ${y + h / 2}) rotate(${rotate}) scale(${object.flip_x ? -1 : 1} ${object.flip_y ? -1 : 1}) translate(${-w / 2} ${-h / 2})`
  const fill = safeColor(object.style?.background) ?? (object.kind === 'note' ? '#f2d18f' : object.kind === 'frame' ? 'none' : 'var(--margin-panel)')
  return <>
    {mark && <Mark {...markProps(object, byId)} />}
    <g transform={transform} opacity={(object.style?.opacity ?? 100) / 100}>
      {object.kind === 'image' && object.image
        ? <svg width={w} height={h} overflow="hidden">
          <image href={'/api/boards/' + encodeURIComponent(board) + '/images/' + object.image}
            x={-crop.x * w / crop.w} y={-crop.y * h / crop.h} width={w / crop.w} height={h / crop.h} preserveAspectRatio="none" />
        </svg>
        : !mark && object.kind !== 'text' && <rect width={w} height={h} rx={object.kind === 'note' ? 3 : 5}
          fill={fill} stroke={object.kind === 'note' ? 'none' : color} strokeWidth={2} />}
      {text && <svg width={w} height={h} overflow="hidden">
        <text x={inset} y={inset + font} fontSize={font} fill={safeColor(object.style?.text_color) ??
          (object.kind === 'note' ? '#382820' : 'var(--margin-heading)')}>
          {lines.map((part, index) => <tspan key={index} x={inset} dy={index ? font * 1.2 : 0}>{part}</tspan>)}
        </text>
      </svg>}
    </g>
  </>
}

function CanvasMap({ board }: { board: BoardSummary }) {
  const ref = useRef<HTMLDivElement>(null)
  const [loaded, setSnapshot] = useState<Board>()
  // Grants can change between the list and snapshot requests. Only reuse
  // the actual snapshot key. Retry missing or mismatched results next poll.
  const snapshot = !board.context_key || loaded?.context_key === board.context_key ? loaded : undefined
  const accessRefresh = authenticated && (!board.context_key || !snapshot) ? board : undefined
  useEffect(() => {
    if (authenticated && !accessRefresh) return
    const controller = new AbortController()
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return
      observer.disconnect()
      void fetch('/api/boards/' + encodeURIComponent(board.id), { signal: controller.signal })
        .then(async response => {
          if (!response.ok) throw Error()
          const data: unknown = await response.json()
          if (!controller.signal.aborted) setSnapshot(validSnapshot(data) ? data : undefined)
        }).catch(() => { if (!controller.signal.aborted) setSnapshot(undefined) })
    })
    observer.observe(ref.current!)
    return () => { controller.abort(); observer.disconnect() }
  }, [board.id, board.version, accessRefresh])

  const objects = snapshot?.objects ?? []
  const byId = new Map(objects.map(object => [object.id, object]))
  const visible = objects.filter(object => !object.anchor && object.kind !== 'thread')
  const boxes = visible.flatMap(object => clippedBounds(object, byId) ?? [])
  const left = Math.min(...boxes.map(box => box.x))
  const top = Math.min(...boxes.map(box => box.y))
  const width = Math.max(...boxes.map(box => box.x + box.w)) - left
  const height = Math.max(...boxes.map(box => box.y + box.h)) - top
  const pad = Math.max(width, height, 100) / 9
  return <div ref={ref} aria-hidden="true" className="catalog-sheet canvas-map" style={{ backgroundColor: snapshot?.background || undefined }}>
    {boxes.length > 0 && <svg className="absolute size-full"
      viewBox={[left - pad, top - pad, width + 2 * pad, height + 2 * pad].join(' ')}>
      <defs>{visible.filter(object => object.kind === 'frame').map(frame =>
        <clipPath key={frame.id} id={`frame-${board.id}-${frame.id}`}>
          <rect x={frame.x} y={frame.y} width={frame.w} height={frame.h} />
        </clipPath>)}</defs>
      {visible.sort(layerOrder).map(object => {
        const frame = clippingFrame(object, byId)
        return <g key={object.id} clipPath={frame && `url(#frame-${board.id}-${frame.id})`}>
          <PreviewObject object={object} byId={byId} board={board.id} />
        </g>
      })}
    </svg>}
  </div>
}

export const CanvasItem = memo(function CanvasItem({ board, time, reviews }: {
  board: BoardSummary, time: string, reviews: boolean,
}) {
  const { open_threads: open = 0, total_threads: total = 0 } = board
  const href = '/boards/' + encodeURIComponent(board.id)
  const discussion = href + '?threads=' + (open ? 'open' : 'resolved')
  return <li className="catalog-work">
    <div className="catalog-open">
      <CanvasMap key={board.context_key ? 'keyed' : 'legacy'} board={board} />
      <a className="catalog-title" href={reviews ? discussion : href}>{board.title}</a>
    </div>
    <div className="catalog-foot">
      <span className="catalog-badges"><PanelsTopLeft aria-hidden size={14} strokeWidth={1.6} />
        <span><span>Canvas</span> · <time dateTime={board.updated_at} title={board.updated_at}>{time}</time></span>
      </span>
      {total > 0 && <a className="catalog-action text-rust" href={discussion}
        aria-label={board.title + ', ' + open + ' open canvas threads, ' + total + ' total'}>
        <MessageCircle size={13} strokeWidth={1.6} />{open ? open + ' open' : 'Resolved'}
      </a>}
    </div>
    <CatalogTrigger item={board} />
  </li>
}, (a, b) => a.time === b.time && a.reviews === b.reviews && (a.board === b.board || !authenticated &&
  a.board.id === b.board.id && a.board.version === b.board.version &&
  a.board.open_threads === b.board.open_threads && a.board.total_threads === b.board.total_threads &&
  a.board.title === b.board.title && a.board.updated_at === b.board.updated_at))

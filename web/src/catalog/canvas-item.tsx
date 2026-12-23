import { memo, useEffect, useRef, useState } from 'react'
import { PanelsTopLeft } from 'lucide-react'
import { isRecord } from '../preview/preview-protocol'
import { Icon, ReviewButton } from '../ui/review-controls'
import type { ReviewSummary } from './catalog-app'
import { ArtifactItem, formatTime } from './artifact-item'
import { CatalogTrigger } from './catalog-menu'
import { validCatalogOrganization, type CatalogOrganization } from './catalog-organization'
import { validBoard as validSnapshot, type Board, type CanvasObject } from '../canvas/model'
import { authenticated } from '../access/hosted-api'
import { layerOrder, line, clippedBounds, clippingFrame, worldBounds } from '../canvas/geometry'
import { Mark, markProps } from '../canvas/marks'

export type BoardSummary = { id: string, title: string, version: number, updated_at: string, created_by_me?: boolean, can_delete?: boolean, organization?: CatalogOrganization }

export function validBoard(value: unknown): value is BoardSummary {
  return isRecord(value) && validCatalogOrganization(value.organization) && typeof value.id === 'string' && typeof value.title === 'string' &&
    (value.created_by_me === undefined || typeof value.created_by_me === 'boolean') &&
    (value.can_delete === undefined || typeof value.can_delete === 'boolean') &&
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

const CanvasMap = memo(function CanvasMap({ board }: { board: BoardSummary }) {
  const ref = useRef<HTMLDivElement>(null)
  const [snapshot, setSnapshot] = useState<Board>()
  // Access to a nested resource can change without a new board version.
  const accessRefresh = authenticated ? board : undefined
  useEffect(() => {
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
}, (a, b) => a.board === b.board || !authenticated &&
  a.board.id === b.board.id && a.board.version === b.board.version)

export function CanvasItem({ board, artifacts, compact }: {
  board: BoardSummary, artifacts?: ReviewSummary[], compact: boolean,
}) {
  const [expanded, setExpanded] = useState(false)
  const href = '/boards/' + encodeURIComponent(board.id)
  const count = artifacts?.length ?? 0
  const label = count + (count === 1 ? ' artifact' : ' artifacts')
  return <li className="min-w-0">
    <div className="catalog-work">
      <div className="catalog-open">
        <CanvasMap board={board} />
        <a className="catalog-title" href={href}>{board.title}</a>
      </div>
      <div className="catalog-foot">
        <span className="catalog-badges"><PanelsTopLeft aria-hidden size={14} strokeWidth={1.6} />
          <span><span>Canvas</span> · <time dateTime={board.updated_at} title={board.updated_at}>{formatTime(board.updated_at)}</time></span>
        </span>
        {count > 0 && <ReviewButton aria-expanded={expanded} aria-label={label + ' in ' + board.title}
          className="relative inline-flex items-center gap-1 text-xs font-semibold text-accent max-[680px]:min-h-11"
          onClick={() => setExpanded(!expanded)}>
          <Icon name={expanded ? 'down' : 'right'} />{label}
        </ReviewButton>}
      </div>
      <CatalogTrigger item={board} />
    </div>
    {expanded && artifacts && count > 0 && <ul className="catalog-children my-0 mr-0 list-none" aria-label={'Artifacts in ' + board.title}>
      {artifacts.map(item => <ArtifactItem key={item.review} item={item} view={compact ? 'list' : 'nested'} time={formatTime(item.updated_at)} />)}
    </ul>}
  </li>
}

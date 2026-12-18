import { ArrowUpRight, PanelsTopLeft } from 'lucide-react'
import { CanvasCover } from './canvas-cover'
import { ResizeHandle } from './marks'
import type { Bounds, CanvasObject } from './model'

export function canvasHref(board: string) {
  return '/boards/' + encodeURIComponent(board)
}

export function CanvasCard({ object, bounds, clipPath, scale, selected, canEdit, placeholder }: {
  object: CanvasObject, bounds: Bounds, clipPath?: string, scale: number, selected: boolean, canEdit: boolean, placeholder: boolean
}) {
  const thumbnail = bounds.w * scale >= 140 && bounds.h * scale >= 90
  return <article className="canvas-object rounded-surface bg-panel shadow-lift"
    data-object={object.id} data-kind="canvas" data-selected={selected || undefined}
    style={{ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, clipPath }}>
    {placeholder || !object.board ?
      <div className="canvas-artifact-placeholder"><span className="flex items-center gap-2"><PanelsTopLeft size={20} />Canvas</span></div> :
      <>
        <div className="size-full overflow-hidden rounded-surface">
          {thumbnail ? <CanvasCover board={object.board} /> :
            <div className="grid size-full place-items-center text-muted"><PanelsTopLeft size={36} aria-label="Canvas" /></div>}
        </div>
        <a data-ui href={canvasHref(object.board)} target="_blank" rel="noopener noreferrer" draggable={false}
          aria-label="Open canvas" title="Open canvas in a new tab"
          className="absolute right-0 top-0 grid size-11 origin-top-right cursor-pointer place-items-center rounded-control bg-panel text-muted hover:text-ink"
          style={{ transform: 'scale(min(1.25, var(--canvas-inverse-zoom)))' }}>
          <ArrowUpRight aria-hidden="true" size={20} />
        </a>
      </>}
    {selected && canEdit && <ResizeHandle />}
  </article>
}

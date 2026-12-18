import { ChevronRight, PanelsTopLeft } from 'lucide-react'
import { CanvasCover } from './canvas-cover'
import { ResizeHandle } from './marks'
import type { Bounds, CanvasObject } from './model'

export function CanvasCard({ object, bounds, clipPath, scale, selected, canEdit, placeholder, onOpen }: {
  object: CanvasObject, bounds: Bounds, clipPath?: string, scale: number, selected: boolean, canEdit: boolean, placeholder: boolean,
  onOpen: () => void
}) {
  const width = bounds.w * scale
  const height = bounds.h * scale
  const thumbnail = width >= 140 && height >= 90
  const label = thumbnail && width >= 220
  return <article className="canvas-object rounded-surface bg-panel shadow-lift"
    data-object={object.id} data-kind="canvas" data-selected={selected || undefined}
    style={{ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, clipPath }}>
    {placeholder || !object.board ?
      <div className="canvas-artifact-placeholder"><span className="flex items-center gap-2"><PanelsTopLeft size={20} />Canvas</span></div> :
      <>
        <div className="size-full overflow-hidden rounded-surface">
          {thumbnail ? <CanvasCover board={object.board} label={label} /> :
            <div className="grid size-full place-items-center text-muted"><PanelsTopLeft size={36} aria-label="Canvas" /></div>}
        </div>
        <button data-ui type="button" onClick={onOpen} aria-label="Open canvas" title="Open canvas"
          className="review-button absolute right-0 top-0 flex h-11 min-w-11 origin-top-right items-center justify-center gap-1 rounded-control bg-panel px-2 text-sm font-semibold text-action"
          style={{ transform: `scale(${Math.min(1, width / 44, height / 44) / scale})` }}>
          {label && 'Open'}<ChevronRight aria-hidden="true" size={18} />
        </button>
      </>}
    {selected && canEdit && <ResizeHandle />}
  </article>
}

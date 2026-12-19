import { ChevronRight, PanelsTopLeft } from 'lucide-react'
import { ResourceMenu, type DeleteResource } from '../ui/delete-resource'
import { buttonClass } from '../ui/review-controls'
import { CanvasCover, useCanvasCover } from './canvas-cover'
import { ResizeHandle } from './marks'
import type { Bounds, CanvasObject } from './model'
import { zoomStyle } from './zoom-style'
import { useObjectLayer } from './layers'

export function CanvasCard({ object, bounds, clipPath, scale, selected, canEdit, placeholder, onOpen, onDelete }: {
  object: CanvasObject, bounds: Bounds, clipPath?: string, scale: number, selected: boolean, canEdit: boolean, placeholder: boolean,
  onOpen: () => void
  onDelete?: (resource: DeleteResource) => void
}) {
  const layer = useObjectLayer(object.id)
  const width = bounds.w * scale
  const height = bounds.h * scale
  const thumbnail = width >= 140 && height >= 90
  const label = thumbnail && width >= 220
  const cover = useCanvasCover(!placeholder && (thumbnail || selected) ? object.board : undefined)
  const canDelete = !!onDelete && cover?.can_delete === true
  const controlScale = Math.min(1, width / (canDelete ? 88 : 44), height / 44) / scale
  return <article className="canvas-object rounded-surface bg-panel shadow-lift"
    data-object={object.id} data-kind="canvas" data-selected={selected || undefined}
    style={{ ...zoomStyle(scale), zIndex: layer, left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, clipPath }}>
    {placeholder || !object.board ?
      <div className="canvas-artifact-placeholder"><span className="flex items-center gap-2"><PanelsTopLeft size={20} />Canvas</span></div> :
      <>
        <div className="size-full overflow-hidden rounded-surface">
          {thumbnail ? <CanvasCover cover={cover} label={label} canDelete={canDelete} /> :
            <div className="grid size-full place-items-center text-muted"><PanelsTopLeft size={36} aria-label="Canvas" /></div>}
        </div>
        {canDelete && object.board && cover && onDelete && <ResourceMenu
          resource={{ kind: 'canvas', id: object.board, title: cover.title }} onDelete={onDelete}
          triggerClass={buttonClass + ' absolute top-0 grid h-11 min-w-11 origin-top-right place-items-center bg-panel px-0'}
          style={{ right: (label ? 84 : 44) * controlScale, transform: `scale(${controlScale})` }} />}
        <button data-ui type="button" onClick={onOpen} aria-label="Open canvas" title="Open canvas"
          className="review-button absolute right-0 top-0 flex h-11 min-w-11 origin-top-right items-center justify-center gap-1 rounded-control bg-panel px-2 text-sm font-semibold text-action"
          style={{ transform: `scale(${controlScale})` }}>
          {label && 'Open'}<ChevronRight aria-hidden="true" size={18} />
        </button>
      </>}
    {selected && canEdit && !object.locked && <ResizeHandle />}
  </article>
}

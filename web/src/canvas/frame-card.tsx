import { memo, useMemo } from 'react'
import { Frame } from 'lucide-react'
import { ResizeHandle } from './marks'
import type { CanvasObject } from './model'
import { zoomStyle } from './zoom-style'
import { useObjectLayer } from './layers'
import './frames.css'

export const FrameCard = memo(function FrameCard({ scale, object, selected, canEdit, editing, onEdit, onSave, onCancel, draft }: {
  scale: number
  object: CanvasObject
  selected?: boolean
  canEdit?: boolean
  editing?: boolean
  onEdit?: (object: CanvasObject) => void
  onSave?: (title: string) => void
  onCancel?: () => void
  draft?: boolean
}) {
  const layer = useObjectLayer(object.id)
  const title = object.text?.trim() || 'Frame'
  // Use whole device pixels so small zoom deltas do not invalidate every border.
  const pixels = window.devicePixelRatio
  const borderWidth = Math.max(1, Math.floor((selected ? 2 : 1) * pixels / scale)) / pixels
  const titleStyle = { transform: `scale(${1 / scale})`, maxWidth: `min(20rem, ${object.w * scale}px)` }
  const label = useMemo(() => <><Frame aria-hidden="true" size={18} strokeWidth={1.55} /><span>{title}</span></>, [title])
  const save = (value: string) => onSave?.(value.trim() || 'Frame')
  return <div className="canvas-frame" data-object={draft ? undefined : object.id} data-kind="frame"
    data-draft={draft || undefined} data-selected={selected || undefined}
    style={{ ...selected && zoomStyle(scale), zIndex: layer, left: object.x, top: object.y, width: object.w, height: object.h }}>
    <div className="canvas-frame-border" aria-hidden="true" style={{ borderWidth }}>
      <svg width="100%" height="100%" overflow="visible">
        <rect width="100%" height="100%" fill="none" stroke="transparent" strokeWidth={9}
          vectorEffect="non-scaling-stroke" pointerEvents={draft ? 'none' : 'stroke'} />
      </svg>
    </div>
    {editing ? <input className="canvas-frame-title" style={titleStyle} data-ui autoFocus aria-label="Frame name" maxLength={160}
      defaultValue={title} onFocus={event => event.currentTarget.select()} onBlur={event => save(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onCancel?.()
        } else if (event.key === 'Enter') {
          event.preventDefault()
          save(event.currentTarget.value)
        }
      }} /> : canEdit && !draft ? <button type="button" className="canvas-frame-title" style={titleStyle} aria-label={`Rename frame ${title}`}
        title={`${title} · Double-click to rename`} onClick={event => { if (event.detail === 0) onEdit?.(object) }}>
      {label}
    </button> : <span className="canvas-frame-title" style={titleStyle} title={title}>{label}</span>}
    {selected && canEdit && !editing && !object.locked && <ResizeHandle />}
  </div>
})

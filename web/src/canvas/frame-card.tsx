import { Frame } from 'lucide-react'
import { ResizeHandle } from './marks'
import type { Bounds, CanvasObject } from './model'
import './frames.css'

export function FrameCard({ object, bounds, selected, canEdit, editing, onEdit, onSave, onCancel, draft }: {
  object: CanvasObject
  bounds: Bounds
  selected?: boolean
  canEdit?: boolean
  editing?: boolean
  onEdit?: () => void
  onSave?: (title: string) => void
  onCancel?: () => void
  draft?: boolean
}) {
  const title = object.text?.trim() || 'Frame'
  const label = <><Frame aria-hidden="true" size={18} strokeWidth={1.55} /><span>{title}</span></>
  const save = (value: string) => onSave?.(value.trim() || 'Frame')
  return <div className="canvas-frame" data-object={draft ? undefined : object.id} data-kind="frame"
    data-draft={draft || undefined} data-selected={selected || undefined}
    style={{ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h }}>
    <div className="canvas-frame-border" aria-hidden="true">
      <span /><span /><span /><span />
    </div>
    {editing ? <input className="canvas-frame-title" data-ui autoFocus aria-label="Frame name" maxLength={160}
      defaultValue={title} onFocus={event => event.currentTarget.select()} onBlur={event => save(event.currentTarget.value)}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onCancel?.()
        } else if (event.key === 'Enter') {
          event.preventDefault()
          save(event.currentTarget.value)
        }
      }} /> : canEdit && !draft ? <button type="button" className="canvas-frame-title" aria-label={`Rename frame ${title}`}
        title={`${title} · Double-click to rename`} onClick={event => { if (event.detail === 0) onEdit?.() }}>
      {label}
    </button> : <span className="canvas-frame-title" title={title}>{label}</span>}
    {selected && canEdit && !editing && <ResizeHandle />}
  </div>
}

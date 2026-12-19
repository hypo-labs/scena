import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { RotateCcw, X } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import type { Bounds, CanvasObject, Point } from './model'
import { readDrawingAsset } from './image-assets'
import './image-crop-editor.css'
const full: Bounds = { x: 0, y: 0, w: 1, h: 1 }
const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
function clamp(value: number, min: number, max: number) { return Math.max(min, Math.min(max, value)) }

export function ImageCropEditor({ board, object, save, close }: { board: string, object: CanvasObject, save: (object: CanvasObject) => void, close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const surface = useRef<HTMLDivElement>(null)
  const [src, setSrc] = useState('')
  const [ratio, setRatio] = useState(1)
  const [crop, setCrop] = useState<Bounds>(object.crop ?? full)
  const [error, setError] = useState('')
  const drag = useRef<{ start: Point, crop: Bounds, handle: string, pointer: number } | undefined>(undefined)
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
    dialog.current?.showModal()
    return () => { if (opener?.isConnected) opener.focus({ preventScroll: true }) }
  }, [])
  useEffect(() => {
    let active = true
    if (object.image) void readDrawingAsset(board, object.image).then(asset => { if (active) setSrc(asset.dataURL) }).catch(() => { if (active) setError('Could not load this image.') })
    return () => { active = false }
  }, [board, object.image])
  function point(event: React.PointerEvent) {
    const bounds = surface.current!.getBoundingClientRect()
    return { x: (event.clientX - bounds.x) / bounds.width, y: (event.clientY - bounds.y) / bounds.height }
  }
  function apply() {
    const before = object.crop ?? full, width = object.w / before.w, height = object.h / before.h
    save({ ...object, crop: crop.x === 0 && crop.y === 0 && crop.w === 1 && crop.h === 1 ? undefined : crop,
      x: object.x + (crop.x - before.x) * width, y: object.y + (crop.y - before.y) * height,
      w: Math.max(1, crop.w * width), h: Math.max(1, crop.h * height) })
    close()
  }
  return <dialog ref={dialog} className="canvas-transfer canvas-image-crop" aria-label="Crop image" onCancel={event => { event.preventDefault(); close() }}>
    <header><h2>Crop image</h2><button className={buttonClass} aria-label="Close crop editor" onClick={close}><X/></button></header>
    <div className="canvas-transfer-body">
      <p>Drag the crop area or its handles. The original image stays available.</p>
      {src && <div className="canvas-crop-surface" ref={surface} style={{ aspectRatio: ratio, maxWidth: `calc(48dvh * ${ratio})` }} onPointerDown={event => {
        if (!(event.target instanceof HTMLElement) || event.button !== 0) return
        const handle = event.target.dataset.cropHandle ?? 'move'
        event.preventDefault(); drag.current = { pointer: event.pointerId, start: point(event), crop, handle }; event.currentTarget.setPointerCapture(event.pointerId)
      }} onPointerMove={event => {
        const active = drag.current
        if (!active || active.pointer !== event.pointerId) return
        const next = point(event), dx = next.x - active.start.x, dy = next.y - active.start.y, original = active.crop
        if (active.handle === 'move') setCrop({ ...original, x: clamp(original.x + dx, 0, 1 - original.w), y: clamp(original.y + dy, 0, 1 - original.h) })
        else {
          let left = original.x, right = original.x + original.w, top = original.y, bottom = original.y + original.h
          if (active.handle.includes('w')) left = clamp(left + dx, 0, right - .02)
          if (active.handle.includes('e')) right = clamp(right + dx, left + .02, 1)
          if (active.handle.includes('n')) top = clamp(top + dy, 0, bottom - .02)
          if (active.handle.includes('s')) bottom = clamp(bottom + dy, top + .02, 1)
          setCrop({ x: left, y: top, w: right - left, h: bottom - top })
        }
      }} onPointerUp={() => { drag.current = undefined }} onPointerCancel={() => { if (drag.current) setCrop(drag.current.crop); drag.current = undefined }}>
        <img src={src} alt="Original image" draggable={false} onLoad={event => setRatio(event.currentTarget.naturalWidth / Math.max(1, event.currentTarget.naturalHeight))}/>
        <div className="canvas-crop-selection" style={{ left: `${crop.x * 100}%`, top: `${crop.y * 100}%`, width: `${crop.w * 100}%`, height: `${crop.h * 100}%` }}>
          {handles.map(handle => <span key={handle} data-crop-handle={handle} aria-hidden="true" />)}
        </div>
      </div>}
      {!src && !error && <p role="status">Loading image…</p>}{error && <p role="alert">{error}</p>}
      <div className="canvas-transfer-row"><button className="canvas-transfer-action" onClick={() => setCrop(full)}><RotateCcw/> Reset crop</button><button className="canvas-transfer-primary" disabled={!src} onClick={apply}>Apply crop</button></div>
    </div>
  </dialog>
}

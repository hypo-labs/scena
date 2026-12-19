import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { X } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import type { Session } from '../access/hosted-api'
import { requestId } from '../request-id'
import { shareHeaders } from './share'
import { objectTransform, ResizeHandle, RotationHandle } from './marks'
import type { Bounds, CanvasObject, Point } from './model'
import { zoomStyle } from './zoom-style'
import { useObjectLayer } from './layers'

import { imageTypes, normalizeImage, uploadImage } from './image-assets'
export { imageTypes } from './image-assets'

export function useImages(board: string, session: Session | undefined, enabled: boolean,
  position: (point?: Point) => Point, insert: (objects: CanvasObject[]) => void, importFile?: (file: File) => Promise<boolean>) {
  const [dragging, setDragging] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const depth = useRef(0)

  async function add(files: FileList, at?: Point) {
    if (!enabled || !files.length || pending) return
    const origin = position(at)
    const items: CanvasObject[] = []
    setPending(true)
    setError('')
    try {
      for (const file of Array.from(files)) {
        if (importFile && /\.(excalidraw|json|png|svg)$/i.test(file.name) && await importFile(file)) continue
        const { png, width, height } = await normalizeImage(file)
        const image = await uploadImage(board, session, png)
        const scale = Math.min(1, 480 / Math.max(width, height))
        const w = width * scale
        const h = height * scale
        items.push({ id: requestId(), image, kind: 'image', w, h,
          x: origin.x - w / 2 + items.length * 32, y: origin.y - h / 2 + items.length * 32 })
      }
    } catch (err) {
      setError(err instanceof Error && !(err instanceof DOMException) ? err.message : 'Could not open this image.')
    } finally {
      setPending(false)
      if (items.length) insert(items)
    }
  }

  const paste = useEffectEvent((event: ClipboardEvent) => {
    if (event.defaultPrevented || !enabled || !event.clipboardData?.files.length || document.querySelector('dialog[open]') ||
      event.target instanceof Element && event.target.closest('textarea,input,[contenteditable]')) return
    event.preventDefault()
    void add(event.clipboardData.files)
  })
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => paste(event)
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])
  const drop = {
    onDragEnter(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      depth.current++
      if (enabled) setDragging(true)
    },
    onDragOver(event: DragEvent) {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.dataTransfer.dropEffect = enabled ? 'copy' : 'none'
    },
    onDragLeave() { if (--depth.current <= 0) { depth.current = 0; setDragging(false) } },
    onDrop(event: DragEvent) {
      event.preventDefault()
      depth.current = 0
      setDragging(false)
      void add(event.dataTransfer.files, { x: event.clientX, y: event.clientY })
    },
  }
  return { drop, dragging, pending, error,
    choose: () => { if (enabled && !pending) input.current?.click() },
    input: <input ref={input} hidden type="file" accept={imageTypes + ",.excalidraw,.json,.jfif,.ico"} multiple aria-label="Choose images"
        onChange={e => { if (e.target.files) void add(e.target.files); e.target.value = '' }} />,
    feedback: dragging ? <div className="canvas-drop">Drop images or drawings here</div> :
      error ? <div className="canvas-status" role="alert">{error}<button className={buttonClass} type="button" aria-label="Dismiss upload error" onClick={() => setError('')}><X size={16} /></button></div> :
      pending ? <div className="canvas-status" role="status">Adding images…</div> : null }
}

export function ImageCard({ scale, board, object, bounds, selected, clipPath, saved, capture, onPhase }: {
  scale: number
  clipPath?: string
  capture?: boolean
  board: string, object: CanvasObject, bounds: Bounds, selected: boolean, saved: boolean, onPhase: (ready: boolean) => void
}) {
  const layer = useObjectLayer(object.id)
  const node = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  const phase = useEffectEvent(onPhase)
  const projected = Math.max(bounds.w, bounds.h) * scale * (capture ? 1 : window.devicePixelRatio)
  const desired = Math.min(4096, Math.max(64, 2 ** Math.ceil(Math.log2(Math.max(1, projected)))))
  // Very small interactive thumbnails do not need a decoded 4k bitmap. A
  // capture always requests image bytes, even if the placement is tiny.
  const loadImage = capture || selected || projected >= 24
  useEffect(() => {
    // The server serves the bitmap once a saved object references its digest.
    if (!saved || !loadImage) return
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      const response = await fetch('/api/boards/' + encodeURIComponent(board) + '/images/' + object.image,
        { headers: shareHeaders(board), signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) })
      if (!response.ok) throw Error()
      const bitmap = await createImageBitmap(await response.blob())
      try {
        if (signal.aborted || !node.current) return
        const canvas = node.current
        const crop = object.crop ?? { x: 0, y: 0, w: 1, h: 1 }
        const resolution = Math.min(1, desired / Math.max(bitmap.width * crop.w, bitmap.height * crop.h))
        canvas.width = Math.max(1, Math.round(bitmap.width * crop.w * resolution))
        canvas.height = Math.max(1, Math.round(bitmap.height * crop.h * resolution))
        canvas.getContext('2d')!.drawImage(bitmap, bitmap.width * crop.x, bitmap.height * crop.y,
          bitmap.width * crop.w, bitmap.height * crop.h, 0, 0, canvas.width, canvas.height)
        phase(true)
      } finally { bitmap.close() }
    }
    void load().catch(() => { if (!signal.aborted) { setFailed(true); phase(false) } })
    return () => controller.abort()
  }, [board, object.image, saved, loadImage, desired, object.crop?.x, object.crop?.y, object.crop?.w, object.crop?.h])
  return <div className="canvas-object canvas-image" data-object={object.id} data-kind="image" data-selected={selected || undefined}
    style={{ ...zoomStyle(scale), zIndex: layer, left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, clipPath, transform: objectTransform(object), transformOrigin: 'center', opacity: (object.style?.opacity ?? 100) / 100 }}>
    {failed ? 'Image unavailable' : loadImage ? <canvas ref={node} role="img" aria-label="Canvas image" /> : <div className="canvas-artifact-placeholder" aria-label="Canvas image" role="img" />}
    {selected && !object.locked && <><ResizeHandle /><RotationHandle /></>}
  </div>
}

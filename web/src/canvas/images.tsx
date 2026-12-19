import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { ImagePlus, X } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import type { Session } from '../access/hosted-api'
import { requestId } from '../request-id'
import { shareHeaders } from './share'
import { ResizeHandle } from './marks'
import type { Bounds, CanvasObject, Point } from './model'
import { zoomStyle } from './zoom-style'

export const imageTypes = 'image/png,image/jpeg,image/webp'

async function normalize(file: File) {
  if (!imageTypes.split(',').includes(file.type) || file.size > 16 * 1024 * 1024) {
    throw Error('Choose a PNG, JPEG or WebP up to 16 MB.')
  }
  const bitmap = await createImageBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')!
    for (const extent of [2048, 1536, 1024]) {
      const scale = Math.min(1, extent / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (png && png.size <= 4 * 1024 * 1024) return { png, width: canvas.width, height: canvas.height }
    }
    throw Error('Choose a smaller image.')
  } finally { bitmap.close() }
}

export function useImages(board: string, session: Session | undefined, enabled: boolean,
  position: (point?: Point) => Point, insert: (objects: CanvasObject[]) => void) {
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
        const { png, width, height } = await normalize(file)
        const response = await fetch('/api/boards/' + encodeURIComponent(board) + '/images', {
          method: 'POST', body: png, signal: AbortSignal.timeout(20000),
          headers: { ...shareHeaders(board), 'Content-Type': 'image/png', ...(session && { 'X-Scena-CSRF': session.csrf_token }) },
        })
        if (response.status === 413) throw Error('Image storage is full for this canvas.')
        if (!response.ok) throw Error('Upload failed. Check your connection and editing access.')
        const { image } = await response.json()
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
    if (!enabled || !event.clipboardData?.files.length || document.querySelector('dialog[open]') ||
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
    button: <><button className={buttonClass} type="button" disabled={!enabled || pending} title="Add image · Drop or paste" aria-label="Add image"
      onClick={() => input.current?.click()}><ImagePlus /></button>
      <input ref={input} hidden type="file" accept={imageTypes} multiple aria-label="Choose images"
        onChange={e => { if (e.target.files) void add(e.target.files); e.target.value = '' }} /></>,
    feedback: dragging ? <div className="canvas-drop">Drop images here</div> :
      error ? <div className="canvas-status" role="alert">{error}<button className={buttonClass} type="button" aria-label="Dismiss upload error" onClick={() => setError('')}><X size={16} /></button></div> :
      pending ? <div className="canvas-status" role="status">Adding images…</div> : null }
}

export function ImageCard({ scale, board, object, bounds, selected, clipPath, saved, onPhase }: {
  scale: number
  clipPath?: string
  board: string, object: CanvasObject, bounds: Bounds, selected: boolean, saved: boolean, onPhase: (ready: boolean) => void
}) {
  const node = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  const phase = useEffectEvent(onPhase)
  useEffect(() => {
    // The server serves the bitmap once a saved object references its digest.
    if (!saved) return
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
        canvas.width = bitmap.width
        canvas.height = bitmap.height
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
        phase(true)
      } finally { bitmap.close() }
    }
    void load().catch(() => { if (!signal.aborted) { setFailed(true); phase(false) } })
    return () => controller.abort()
  }, [board, object.image, saved])
  return <div className="canvas-object canvas-image" data-object={object.id} data-kind="image" data-selected={selected || undefined}
    style={{ ...zoomStyle(scale), left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h, clipPath }}>
    {failed ? 'Image unavailable' : <canvas ref={node} role="img" aria-label="Canvas image" />}
    {selected && <ResizeHandle />}
  </div>
}

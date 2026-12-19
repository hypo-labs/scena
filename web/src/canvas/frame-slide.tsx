import { useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '../access/hosted-api'
import type { BoardReviewSync } from '../review/board-review-sync'
import type { Snapshot } from '../review/use-review'
import { labelBounds, worldBounds } from './geometry'
import { WebEmbed } from './web-embed'
import { LayerProvider, useLayers } from './layers'
import { ImageCard } from './images'
import { MarkLayer, ShapeLabel, shapeLabel, TextCard } from './marks'
import type { Board, CanvasObject } from './model'
import { PlayerPreview } from './presentation'
import { slideTitle, visibleSlideContents } from './slide-model'

export type FrameContentProps = {
  board: Board
  frame: CanvasObject
  step: number
  size: { width: number, height: number }
  reads: BoardReviewSync<Snapshot>
  session?: Session
  onSnapshot: (id: string, snapshot?: Snapshot) => void
  onExit: () => void
  thumbnail?: boolean
  active?: boolean
}

const nothing = () => {}
const noMoving = new Map<string, CanvasObject>()
const fresh = () => false

// Frame content uses the same geometry, ink, text, image and isolated preview
// components as the editor. The frame itself is the viewport and clip boundary.
export function FrameSlide({ board, frame, step, size, reads, session, onSnapshot, onExit, thumbnail, active = true }: FrameContentProps) {
  const slide = useRef<HTMLDivElement>(null)
  const [thumbnailVisible, setThumbnailVisible] = useState(false)
  useEffect(() => {
    if (!thumbnail || !slide.current) return
    const observer = new IntersectionObserver(([entry]) => setThumbnailVisible(!!entry?.isIntersecting))
    observer.observe(slide.current)
    return () => observer.disconnect()
  }, [thumbnail])
  const byId = useMemo(() => new Map(board.objects.map(object => [object.id, object])), [board.objects])
  const objects = visibleSlideContents(frame, board.objects, step)
  const layers = useLayers(objects)
  const [imageStatus, setImageStatus] = useState<Record<string, boolean>>({})
  const images = objects.filter(object => object.kind === 'image')
  const imageReady = (object: CanvasObject) => imageStatus[object.id + '/' + object.image]
  const loadingImages = images.some(object => imageReady(object) === undefined)
  const failedImages = images.some(object => imageReady(object) === false)
  const scale = Math.max(0, Math.min(size.width / frame.w, size.height / frame.h))
  return <div ref={slide} className="presentation-screen frame-slide" data-slide={frame.id} data-slide-loading={loadingImages || undefined} data-slide-failed={failedImages || undefined}
    style={{ width: frame.w * scale, height: frame.h * scale }}>
    <div className="presentation-viewport" style={{ width: frame.w, height: frame.h, transform: 'scale(' + scale + ')' }}>
      <LayerProvider value={layers}><div className="canvas-world" data-layered={!!layers || undefined} style={{ transform: `translate(${-frame.x}px, ${-frame.y}px)` }}>
        {images.map(object => <ImageCard key={object.id} object={object}
          board={board.id} scale={scale || 1} selected={false} saved={true} capture={!thumbnail} bounds={worldBounds(object, byId)} onPhase={ready => setImageStatus(previous => {
            const key = object.id + '/' + object.image
            return previous[key] === ready ? previous : { ...previous, [key]: ready }
          })} />)}
        {objects.filter(object => object.kind === 'artifact' || object.kind === 'canvas').map(object => {
          const bounds = worldBounds(object, byId)
          return <div key={object.id} className="frame-slide-artifact" style={{ left: bounds.x, top: bounds.y, width: bounds.w, height: bounds.h }}>
            {object.kind === 'artifact' && (!thumbnail || thumbnailVisible) ? <PlayerPreview object={object} boardId={board.id}
              reads={reads} size={{ width: bounds.w, height: bounds.h }} active={active} session={session} thumbnail={thumbnail}
              onNavigate={nothing} onExit={onExit} onSnapshot={onSnapshot} /> :
              <div className="frame-slide-artifact-label">{object.text || (object.kind === 'canvas' ? 'Canvas' : 'HTML artifact')}</div>}
          </div>
        })}
        {objects.filter(object => object.kind === 'embed').map(object => <WebEmbed key={object.id} object={object} bounds={worldBounds(object, byId)} scale={scale || 1} canEdit={false} interactive={active && !thumbnail} />)}
        <MarkLayer objects={[frame, ...objects]} byId={byId} moving={noMoving} staleRevision={fresh} />
        {objects.filter(object => shapeLabel(object) && object.text).map(object => <ShapeLabel key={object.id}
          object={object} bounds={labelBounds(object, byId)} editing={false} onCancel={nothing} onSave={nothing} onHeight={nothing} />)}
        {objects.filter(object => object.kind === 'text' || object.kind === 'note').map(object => {
          const bounds = worldBounds(object, byId)
          return <TextCard key={object.id} object={object} x={bounds.x} y={bounds.y} selected={false} canEdit={false} staleRevision={false} />
        })}
      </div></LayerProvider>
    </div>
    {thumbnail && <span className="sr-only">{slideTitle(frame)}</span>}
  </div>
}

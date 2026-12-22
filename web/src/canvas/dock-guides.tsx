import type { DockGuide } from './use-canvas-gestures'
import { zoomStyle } from './zoom-style'

// A line through the centers of connected objects while a drag holds them in line.
export function DockGuides({ guides, zoom }: { guides: DockGuide[], zoom: number }) {
  return guides.map(({ axis, at, start, end, centers }) => <div key={axis} aria-hidden="true">
    <span className="canvas-dock-guide" data-axis={axis} style={{ ...zoomStyle(zoom),
      ...(axis === 'x' ? { left: at, top: start, height: end - start } : { left: start, top: at, width: end - start }) }} />
    {centers.map((center, index) => <span key={index} className="canvas-dock-center"
      style={{ ...zoomStyle(zoom), left: center.x, top: center.y }} />)}
  </div>)
}

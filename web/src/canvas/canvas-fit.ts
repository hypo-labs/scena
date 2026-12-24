import { fitCamera } from './geometry'
import type { Bounds, Camera } from './model'

const chromeGap = 10

function intersection(a: Bounds, b: Bounds): Bounds {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) }
}

// Keep the stage origin when fitting into an unobstructed part of the workspace.
export function fitWorkspace(bounds: Bounds[], stage: HTMLElement | null, width: number, height: number): Camera {
  if (!stage || !bounds.length) return fitCamera(bounds, width, height)
  const parent = stage.parentElement
  if (!parent) return fitCamera(bounds, width, height)
  const stageBox = stage.getBoundingClientRect()
  const viewport = window.visualViewport
  const safeArea = parent.querySelector('.canvas-dock-area')?.getBoundingClientRect()
  const left = Math.max(viewport?.offsetLeft ?? 0, (safeArea?.left ?? 8) - 8)
  const top = viewport?.offsetTop ?? 0
  const right = Math.min((viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth), (safeArea?.right ?? window.innerWidth - 8) + 8)
  const bottom = top + (viewport?.height ?? window.innerHeight)
  const room = intersection({ x: 0, y: 0, w: width, h: height }, { x: left - stageBox.left, y: top - stageBox.top, w: right - left, h: bottom - top })
  const local = (element: Element): Bounds | undefined => {
    if (getComputedStyle(element).visibility === 'hidden' || !element.getClientRects().length) return
    const box = element.getBoundingClientRect()
    if (!box.width || !box.height) return
    return { x: box.left - stageBox.left - chromeGap, y: box.top - stageBox.top - chromeGap, w: box.width + chromeGap * 2, h: box.height + chromeGap * 2 }
  }
  for (const dock of parent.querySelectorAll('.canvas-dock')) {
    const box = local(dock)
    if (!box) continue
    const side = dock.getAttribute('data-position')
    if (side === 'left') { const right = room.x + room.w; room.x = Math.max(room.x, box.x + box.w); room.w = right - room.x }
    else if (side === 'right') room.w = Math.min(room.w, box.x - room.x)
    else room.h = Math.min(room.h, box.y - room.y)
  }
  let candidates = [room]
  // Floating panels can occupy a corner. Keep the largest useful rectangle for the actual contents.
  for (const element of parent.querySelectorAll('.canvas-inspector, .canvas-view-panel, .canvas-minimap, .canvas-discussion, .canvas-picker, .canvas-library-panel, .canvas-status, .canvas-connect-hint, .canvas-path-actions, .canvas-transfer-export-job, .canvas-view-exit, .canvas-review-overlay > .inbox-drawer:not(:modal)')) {
    const box = local(element)
    if (!box) continue
    const next = candidates.flatMap(candidate => {
      const overlap = intersection(box, candidate)
      if (!overlap.w || !overlap.h) return [candidate]
      return [
        { ...candidate, w: box.x - candidate.x },
        { ...candidate, x: box.x + box.w, w: candidate.x + candidate.w - box.x - box.w },
        { ...candidate, h: box.y - candidate.y },
        { ...candidate, y: box.y + box.h, h: candidate.y + candidate.h - box.y - box.h },
      ].filter(rect => rect.w > 20 && rect.h > 20)
    })
    if (next.length) candidates = next
  }
  const content = {
    left: Math.min(...bounds.map(box => box.x)), right: Math.max(...bounds.map(box => box.x + box.w)),
    top: Math.min(...bounds.map(box => box.y)), bottom: Math.max(...bounds.map(box => box.y + box.h)),
  }
  const fitted = candidates.filter(rect => rect.w > 0 && rect.h > 0).map(rect => {
    const oldPad = Math.min(176, width / 3, height / 3)
    const padding = { x: Math.min(rect.w / 3, Math.max(20, oldPad - (width - rect.w))),
      y: Math.min(rect.h / 3, Math.max(96, oldPad - (height - rect.h))) }
    const camera = fitCamera(bounds, rect.w, rect.h, padding)
    // Keep the content centered on the stage when it already fits. This also
    // preserves the initial zoom anchor for thin or extremely large drawings.
    const x = (content.left + content.right - width / camera.zoom) / 2
    const y = (content.top + content.bottom - height / camera.zoom) / 2
    const minX = content.right - (rect.x + rect.w - padding.x / 2) / camera.zoom
    const maxX = content.left - (rect.x + padding.x / 2) / camera.zoom
    const minY = content.bottom - (rect.y + rect.h - padding.y / 2) / camera.zoom
    const maxY = content.top - (rect.y + padding.y / 2) / camera.zoom
    return { camera: { ...camera, x: minX <= maxX ? Math.max(minX, Math.min(maxX, x)) : camera.x - rect.x / camera.zoom,
      y: minY <= maxY ? Math.max(minY, Math.min(maxY, y)) : camera.y - rect.y / camera.zoom }, area: rect.w * rect.h }
  }).sort((a, b) => b.camera.zoom - a.camera.zoom || b.area - a.area)[0]
  return fitted?.camera ?? fitCamera(bounds, width, height)
}

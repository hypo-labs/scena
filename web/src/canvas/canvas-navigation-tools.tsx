import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { ChevronDown, ChevronUp, Maximize, X } from 'lucide-react'
import { setCanvasLanguage, useCanvasLanguage } from './canvas-language'
import type { CanvasLanguage } from './canvas-language'
import { buttonClass, PanelSearch } from '../ui/review-controls'
import { clippedBounds, zoomAt } from './geometry'
import type { Bounds, Camera, CanvasObject, Point } from './model'

export type ViewPreferences = {
  grid: boolean
  gridSize: number
  snap: boolean
  snapSize: number
  align: boolean
  midpoints: boolean
  equalGaps: boolean
  docking: boolean
  binding: boolean
  selection: 'overlap' | 'contain'
  wheel: 'zoom' | 'pan'
  keymap: 'scena' | 'excalidraw'
}

const defaults: ViewPreferences = {
  grid: true, gridSize: 24, snap: false, snapSize: 24,
  align: false, midpoints: false, equalGaps: false, docking: true, binding: true,
  selection: 'overlap', wheel: 'zoom', keymap: 'scena',
}

const steps = [8, 12, 16, 24, 32, 48, 64, 96]
export function useCanvasViewPreferences(board: string) {
  const key = 'scena.canvas.view.' + board
  const [settings, setSettings] = useState<ViewPreferences>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? '{}')
      const valid = { ...defaults }
      for (const name of ['grid', 'snap', 'align', 'midpoints', 'equalGaps', 'docking', 'binding'] as const) {
        if (typeof saved[name] === 'boolean') valid[name] = saved[name]
      }
      if (steps.includes(saved.gridSize)) valid.gridSize = saved.gridSize
      if (steps.includes(saved.snapSize)) valid.snapSize = saved.snapSize
      if (saved.selection === 'contain') valid.selection = 'contain'
      if (saved.wheel === 'pan') valid.wheel = 'pan'
      if (saved.keymap === 'excalidraw') valid.keymap = 'excalidraw'
      return valid
    } catch { return defaults }
  })
  function update(change: Partial<ViewPreferences>) {
    setSettings(current => {
      const next = { ...current, ...change }
      try { localStorage.setItem(key, JSON.stringify(next)) } catch { /* Apply to the open canvas. */ }
      return next
    })
  }
  return { settings, update }
}

export function ViewPanel({ label, close, children }: { label: string, close: () => void, children: ReactNode }) {
  const { t, dir } = useCanvasLanguage()
  const panel = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (!panel.current?.contains(document.activeElement)) panel.current?.querySelector<HTMLButtonElement>('header button')?.focus({ preventScroll: true })
  }, [label])
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    if (!viewport) return
    const update = () => {
      panel.current?.style.setProperty('--view-keyboard', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px')
      panel.current?.style.setProperty('--view-height', viewport.height * .6 + 'px')
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => { viewport.removeEventListener('resize', update); viewport.removeEventListener('scroll', update) }
  }, [])
  return <section ref={panel} className="canvas-panel canvas-view-panel" dir={dir} aria-label={t(label)} onKeyDown={event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
  }}>
    <header><h2 className="inbox-heading">{t(label)}</h2><button type="button" className={buttonClass} aria-label={'Close ' + label.toLowerCase()}
      onClick={close}><X aria-hidden="true" /></button></header>
    <div className="canvas-view-content">{children}</div>
  </section>
}

export function ViewSettings({ settings, update, count, dimensions, background, setBackground }: {
  settings: ViewPreferences, update: (change: Partial<ViewPreferences>) => void, count: number, dimensions: Bounds,
  background: string, setBackground?: (color: string) => void,
}) {
  const { t, locale } = useCanvasLanguage()
  const toggles = [
    ['grid', 'Show grid'], ['snap', 'Snap to grid'], ['align', 'Align objects to edges'],
    ['midpoints', 'Align object centers'], ['equalGaps', 'Snap to equal gaps'],
    ['docking', 'Align connected objects'], ['binding', 'Bind arrows to objects'],
  ] as const
  function step(name: 'gridSize' | 'snapSize', label: string) {
    return <label className="canvas-view-field"><span>{t(label)}</span><select aria-label={t(label)} value={settings[name]}
      onChange={event => update({ [name]: Number(event.target.value) })}>
      {steps.map(value => <option key={value} value={value}>{value} px</option>)}
    </select></label>
  }
  return <>
    <div className="canvas-view-settings">
      {toggles.map(([name, label]) => <label key={name} className="canvas-view-check">
        <input type="checkbox" checked={settings[name]} onChange={event => update({ [name]: event.target.checked })} />{t(label)}
      </label>)}
      {step('gridSize', 'Grid spacing')}
      {step('snapSize', 'Snap step')}
      <label className="canvas-view-field"><span>{t("Board background")}</span>
        <input type="color" aria-label={t("Canvas background")} value={background || '#faf9f6'} disabled={!setBackground}
          onChange={event => setBackground?.(event.target.value)} />
      </label>
      <button type="button" className={buttonClass} disabled={!setBackground || !background} onClick={() => setBackground?.('')}>{t("Use theme background")}</button>
      <label className="canvas-view-field"><span>{t("Marquee selection")}</span>
        <select value={settings.selection} aria-label={t("Marquee selection")} onChange={event => update({ selection: event.target.value as ViewPreferences['selection'] })}>
          <option value="overlap">{t("Overlap")}</option><option value="contain">{t("Contain")}</option>
        </select>
      </label>
      <label className="canvas-view-field"><span>{t("Mouse wheel")}</span>
        <select value={settings.wheel} aria-label={t("Mouse wheel")} onChange={event => update({ wheel: event.target.value as ViewPreferences['wheel'] })}>
          <option value="zoom">{t("Zoom")}</option><option value="pan">{t("Pan")}</option>
        </select>
      </label>
      <label className="canvas-view-field"><span>{t("Keyboard shortcuts")}</span><select aria-label={t("Keyboard layout")} value={settings.keymap} onChange={event => update({ keymap: event.target.value as ViewPreferences['keymap'] })}><option value="scena">Scena (0 fits)</option><option value="excalidraw">Excalidraw (0 erases)</option></select></label>
      <label className="canvas-view-field"><span>{t('Language')}</span><select aria-label={t('Language')} value={locale} onChange={event => setCanvasLanguage(event.target.value as CanvasLanguage)}><option value="en">English</option><option value="pt-BR">Português (Brasil)</option><option value="es">Español</option><option value="ar">العربية</option></select></label>
    </div>
    <div className="canvas-view-stats">
      <span>{count} {count === 1 ? 'object' : 'objects'}</span>
      <span>{Math.round(dimensions.w)} × {Math.round(dimensions.h)} px</span>
    </div>
  </>
}

const kindNames: Partial<Record<CanvasObject['kind'], string>> = {
  artifact: 'HTML artifact', canvas: 'Linked canvas', image: 'Image', frame: 'Frame', note: 'Sticky note',
  text: 'Text', draw: 'Freehand', rect: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond',
  line: 'Line', arrow: 'Arrow', connection: 'Connection', thread: 'Comment',
}
function kindLabel(object: CanvasObject) {
  return kindNames[object.kind] ?? object.kind
}
function objectLabel(object: CanvasObject) {
  return object.kind === 'thread' ? object.messages?.find(message => !message.deleted)?.text : object.text
}
export function ObjectSearch({ objects, selection, reveal, initialSearch }: {
  objects: CanvasObject[], selection: string[], reveal: (id: string) => void, initialSearch: boolean,
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const matches = objects.filter(object => !query.trim() ||
    (kindLabel(object) + ' ' + (objectLabel(object) ?? '')).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const current = Math.min(index, Math.max(0, matches.length - 1))
  const list = useRef<HTMLDivElement>(null)
  function navigate(delta: number) {
    if (!matches.length) return
    const next = (current + delta + matches.length) % matches.length
    setIndex(next)
    reveal(matches[next]!.id)
  }
  useLayoutEffect(() => {
    list.current?.querySelector('[data-current]')?.scrollIntoView({ block: 'nearest' })
  }, [current, query])
  return <>
    <div onKeyDown={event => {
      if (event.key === 'Enter' && matches.length) {
        event.preventDefault()
        const match = matches[current]!
        if (selection.includes(match.id)) navigate(event.shiftKey ? -1 : 1)
        else reveal(match.id)
      }
    }}><PanelSearch label="Search canvas" value={query} onChange={value => { setQuery(value); setIndex(0) }} autoFocus={initialSearch} /></div>
    <div className="canvas-search-results">
      <span aria-live="polite">{matches.length ? query ? `${current + 1} of ${matches.length} matches` : `${matches.length} objects` : 'No matches'}</span>
      <button type="button" className={buttonClass} aria-label="Previous match" disabled={!matches.length}
        onClick={() => navigate(-1)}><ChevronUp /></button>
      <button type="button" className={buttonClass} aria-label="Next match" disabled={!matches.length}
        onClick={() => navigate(1)}><ChevronDown /></button>
    </div>
    <div ref={list} className="canvas-object-list" role="group" aria-label="Canvas objects"
      onKeyDown={event => {
        const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
        const current = rows.indexOf(document.activeElement as HTMLButtonElement)
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 :
            (current + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
          rows[next]?.focus()
        }
      }}>
      {matches.map((object, i) => <button key={object.id} className="review-button canvas-object-row"
        type="button" data-current={i === current || undefined} aria-pressed={selection.includes(object.id)}
        onClick={() => { setIndex(i); reveal(object.id) }}>
        <span>{objectLabel(object) || kindLabel(object)}</span>
        <small>{kindLabel(object)}{'locked' in object && object.locked ? ' · Locked' : ''}</small>
      </button>)}
    </div>
  </>
}

export function sceneBounds(bounds: Bounds[]): Bounds {
  if (!bounds.length) return { x: 0, y: 0, w: 0, h: 0 }
  const x = Math.min(...bounds.map(box => box.x))
  const y = Math.min(...bounds.map(box => box.y))
  return { x, y, w: Math.max(...bounds.map(box => box.x + box.w)) - x, h: Math.max(...bounds.map(box => box.y + box.h)) - y }
}

function mapBounds(bounds: Bounds[], viewport: Bounds) {
  const scene = sceneBounds([...bounds, viewport])
  const pad = Math.max(24, Math.max(scene.w, scene.h) * .06)
  const w = scene.w + 2 * pad
  const h = scene.h + 2 * pad
  const ratio = 200 / 128
  const width = Math.max(w, h * ratio)
  const height = Math.max(h, w / ratio)
  return { x: scene.x - (width - scene.w) / 2, y: scene.y - (height - scene.h) / 2, w: width, h: height }
}

export function Minimap({ objects, camera, size, onCamera, fit, close }: {
  objects: Map<string, CanvasObject>, camera: Camera, size: { w: number, h: number },
  onCamera: (camera: Camera) => void, fit: () => void, close: () => void,
}) {
  const viewport = { x: camera.x, y: camera.y, w: size.w / camera.zoom, h: size.h / camera.zoom }
  const items = [...objects.values()].flatMap(object => {
    const bounds = clippedBounds(object, objects)
    return bounds ? [{ object, bounds }] : []
  })
  const extent = mapBounds(items.map(item => item.bounds), viewport)
  const dragging = useRef<{ extent: Bounds, offset: Point }>(undefined)
  const [fixed, setFixed] = useState<Bounds>()
  const svg = useRef<SVGSVGElement>(null)
  const latest = useRef({ camera, size, extent, onCamera })
  latest.current = { camera, size, extent, onCamera }
  const map = fixed ?? extent

  function world(client: Point, area: Bounds, element: SVGSVGElement) {
    const rect = element.getBoundingClientRect()
    return { x: area.x + (client.x - rect.left) / rect.width * area.w,
      y: area.y + (client.y - rect.top) / rect.height * area.h }
  }
  function move(event: PointerEvent<SVGSVGElement>) {
    const active = dragging.current
    if (!active) return
    const point = world({ x: event.clientX, y: event.clientY }, active.extent, event.currentTarget)
    onCamera({ ...camera, x: point.x - active.offset.x, y: point.y - active.offset.y })
  }
  function release() { dragging.current = undefined; setFixed(undefined) }
  useEffect(() => {
    const element = svg.current
    if (!element) return
    function wheel(event: WheelEvent) {
      event.preventDefault()
      const { camera, size, extent, onCamera } = latest.current
      const point = world({ x: event.clientX, y: event.clientY }, extent, element!)
      const center = { x: size.w / 2, y: size.h / 2 }
      const focused = { ...camera, x: point.x - center.x / camera.zoom, y: point.y - center.y / camera.zoom }
      onCamera(zoomAt(focused, Math.exp(-event.deltaY * .0015), center))
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => element.removeEventListener('wheel', wheel)
  }, [])
  function key(event: KeyboardEvent<SVGSVGElement>) {
    const offset = event.shiftKey ? .5 : .15
    const x = event.key === 'ArrowLeft' ? -viewport.w * offset : event.key === 'ArrowRight' ? viewport.w * offset : 0
    const y = event.key === 'ArrowUp' ? -viewport.h * offset : event.key === 'ArrowDown' ? viewport.h * offset : 0
    if (!x && !y) return
    event.preventDefault()
    event.stopPropagation()
    onCamera({ ...camera, x: camera.x + x, y: camera.y + y })
  }
  return <section className="canvas-panel canvas-minimap" aria-label="Minimap">
    <header><h2 className="inbox-heading">Minimap</h2><button type="button" className={buttonClass} aria-label="Fit canvas from minimap" onClick={fit}><Maximize /></button>
      <button type="button" className={buttonClass} aria-label="Close minimap" onClick={close}><X /></button></header>
    <svg ref={svg} role="application" aria-label="Minimap viewport" tabIndex={0} viewBox={`${map.x} ${map.y} ${map.w} ${map.h}`}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        const point = world({ x: event.clientX, y: event.clientY }, map, event.currentTarget)
        const inside = point.x >= viewport.x && point.x <= viewport.x + viewport.w && point.y >= viewport.y && point.y <= viewport.y + viewport.h
        const offset = inside ? { x: point.x - viewport.x, y: point.y - viewport.y } : { x: viewport.w / 2, y: viewport.h / 2 }
        dragging.current = { extent: map, offset }
        setFixed(map)
        onCamera({ ...camera, x: point.x - offset.x, y: point.y - offset.y })
      }} onPointerMove={move} onPointerUp={release} onPointerCancel={release} onLostPointerCapture={release} onKeyDown={key}>
      {items.map(({ object, bounds }) => <rect key={object.id} x={bounds.x} y={bounds.y} width={Math.max(bounds.w, map.w / 200)}
        height={Math.max(bounds.h, map.h / 128)} fill={object.kind === 'frame' ? 'none' : 'var(--margin-action)'}
        fillOpacity={object.kind === 'artifact' ? .4 : .65} stroke="var(--margin-action)" strokeOpacity=".65"
        strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
      <rect data-minimap-viewport x={viewport.x} y={viewport.y} width={viewport.w} height={viewport.h}
        fill="var(--margin-rust)" fillOpacity=".12" stroke="var(--margin-rust)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  </section>
}

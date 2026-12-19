import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronUp, FlipHorizontal2, FlipVertical2, Lock, LockOpen, MoveHorizontal, MoveVertical, RotateCcw } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import { convertShape, isGeometric } from './shape-actions'
import type { GeometricKind } from './shape-actions'
import { layerOrder, visibleBounds, worldBounds } from './geometry'
import { arrowheads } from './model'
import type { CanvasObject, ObjectStyle } from './model'
import './appearance-inspector.css'

const styles = ['rect', 'ellipse', 'diamond', 'line', 'arrow', 'connection', 'draw', 'text', 'note']
const shapes = ['rect', 'ellipse', 'diamond', 'note']
const edges = ['line', 'arrow', 'connection']
const transforms = ['rect', 'ellipse', 'diamond', 'draw', 'line', 'arrow', 'connection', 'image', 'text', 'note', 'embed']
const palette = ['#593628', '#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00', '#9c36b5', '#ffffff']

function equalValue<T>(items: CanvasObject[], get: (item: CanvasObject) => T): T | undefined {
  const value = items[0] && get(items[0])
  return items.every(item => get(item) === value) ? value : undefined
}
function SelectField({ label, value, options, change }: { label: string, value?: string | number, options: readonly (readonly [string | number, string])[], change: (value: string) => void }) {
  return <label className="canvas-property"><span>{label}</span><select aria-label={label} value={value ?? ''} onChange={event => change(event.target.value)}>
    {value === undefined && <option value="" disabled>Mixed</option>}{options.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
  </select></label>
}
function NumberField({ label, value, min = -10_000_000, max = 10_000_000, step = 1, change }: {
  label: string, value?: number, min?: number, max?: number, step?: number, change: (value: number) => void,
}) {
  const cancelled = useRef(false)
  const [draft, setDraft] = useState(value === undefined ? '' : String(Math.round(value * 1000) / 1000))
  useEffect(() => setDraft(value === undefined ? '' : String(Math.round(value * 1000) / 1000)), [value])
  function commit() {
    if (cancelled.current) { cancelled.current = false; return }
    if (!draft.trim() || !Number.isFinite(Number(draft))) { setDraft(value === undefined ? '' : String(value)); return }
    const next = Math.max(min, Math.min(max, Number(draft)))
    if (next !== value) change(next)
    setDraft(String(next))
  }
  return <label className="canvas-property"><span>{label}</span><input aria-label={label} type="number" min={min} max={max} step={step} placeholder="Mixed"
    value={draft} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
      if (event.key === 'Escape') { event.preventDefault(); cancelled.current = true; setDraft(value === undefined ? '' : String(value)); event.currentTarget.blur() }
    }}/></label>
}
function BackgroundField({ value, change, name = 'Background' }: { value?: string, change: (value: string) => void, name?: string }) {
  const [draft, setDraft] = useState(value ?? '')
  useEffect(() => setDraft(value ?? ''), [value])
  const color = value?.match(/^#[a-f\d]{6}$/i) ? value : '#ffcf4a'
  return <div className="canvas-property-color"><label className="canvas-property"><span>{name}</span><input aria-label={name + " color"} type="color" value={color} onChange={event => change(event.target.value)} /></label>
    <div className="canvas-property-swatches">{['transparent', ...palette].map(item => <button type="button" key={item} aria-label={`${name} ${item}`} title={item} aria-pressed={item === value} style={{ background: item }} data-transparent={item === 'transparent' || undefined} onClick={() => change(item)} />)}</div>
    <label className="canvas-property"><span>Hex / alpha</span><input aria-label={name + " hex with alpha"} value={draft} placeholder="Mixed" onChange={event => setDraft(event.target.value)} onBlur={() => {
      if (/^(?:transparent|#[a-f0-9]{3}|#[a-f0-9]{4}|#[a-f0-9]{6}|#[a-f0-9]{8})$/i.test(draft)) change(draft)
      else setDraft(value ?? '')
    }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}/></label>
  </div>
}

export function AppearanceInspector({ items, update }: { items: CanvasObject[], update: (put: CanvasObject[]) => void }) {
  const colored = items.filter(item => !item.locked && styles.includes(item.kind))
  const filled = colored.filter(item => shapes.includes(item.kind) || item.closed)
  const marks = colored.filter(item => item.kind !== 'text' && item.kind !== 'note')
  const strokes = marks.filter(item => item.kind !== 'draw')
  const text = colored.filter(item => item.kind === 'text' || item.kind === 'note' || item.text !== undefined || ['rect', 'ellipse', 'diamond', ...edges].includes(item.kind))
  const arrows = colored.filter(item => edges.includes(item.kind))
  const pens = colored.filter(item => item.kind === 'draw')
  const opacity = items.filter(item => !item.locked && !['artifact', 'canvas', 'frame', 'thread'].includes(item.kind))
  function setStyle<K extends keyof ObjectStyle>(targets: CanvasObject[], field: K, value: ObjectStyle[K]) {
    update(targets.map(item => ({ ...item, style: { ...item.style, [field]: value } })))
  }
  const geometric = colored.filter(isGeometric)
  return <>
    {!!geometric.length && <section className="canvas-inspector-section"><h3>Shape</h3><SelectField label="Shape type" value={equalValue(geometric, item => item.kind)} options={[["rect", "Rectangle"], ["ellipse", "Ellipse"], ["diamond", "Diamond"]]} change={value => update(geometric.map(item => convertShape(item, value as GeometricKind)))}/></section>}
    {!!filled.length && <section className="canvas-inspector-section"><h3>Fill</h3>
      <BackgroundField value={equalValue(filled, item => item.style?.background ?? (item.filled ? item.color ?? '#593628' : item.kind === 'note' ? item.color ?? '#ffcf4a' : 'transparent'))} change={value => setStyle(filled, 'background', value)}/>
      <SelectField label="Fill pattern" value={equalValue(filled, item => item.style?.fill ?? 'solid')}
        options={[["solid", "Solid"], ["hachure", "Hachure"], ["cross-hatch", "Cross hatch"], ["zigzag", "Zigzag"]]} change={value => setStyle(filled, 'fill', value as ObjectStyle['fill'])}/>
    </section>}
    {!!marks.length && <section className="canvas-inspector-section"><h3>Stroke</h3>
      {!!strokes.length && <><SelectField label="Stroke style" value={equalValue(strokes, item => item.style?.stroke_style ?? (item.dashed ? 'dashed' : 'solid'))} options={[["solid", "Solid"], ["dashed", "Dashed"], ["dotted", "Dotted"]]}
        change={value => setStyle(strokes, 'stroke_style', value as ObjectStyle['stroke_style'])}/>
      <SelectField label="Sloppiness" value={equalValue(strokes, item => item.style?.roughness ?? 0)} options={[[0, 'Precise'], [1, 'Sketch'], [2, 'Loose']]} change={value => setStyle(strokes, 'roughness', Number(value) as ObjectStyle['roughness'])}/>
      <SelectField label="Corners" value={equalValue(strokes, item => item.style?.rounded === false ? 'sharp' : 'round')} options={[["sharp", "Sharp"], ["round", "Rounded"]]} change={value => setStyle(strokes, 'rounded', value === 'round')}/></>}
      {!!pens.length && <SelectField label="Pen pressure" value={equalValue(pens, item => item.style?.pressure ?? 'variable')} options={[["variable", "Variable"], ["constant", "Constant"]]} change={value => setStyle(pens, 'pressure', value as ObjectStyle['pressure'])}/>}
    </section>}
    {!!arrows.length && <section className="canvas-inspector-section"><h3>Path</h3>
      <SelectField label="Arrow routing" value={equalValue(arrows, item => item.style?.route ?? 'straight')} options={[["straight", "Straight"], ["curved", "Curved"], ["elbow", "Orthogonal"]]} change={value => setStyle(arrows, 'route', value as ObjectStyle['route'])}/>
      {(['start_head', 'end_head'] as const).map((field, i) => <SelectField key={field} label={i ? 'End arrowhead' : 'Start arrowhead'}
        value={equalValue(arrows, item => item.style?.[field] ?? (i && item.kind !== 'line' ? 'arrow' : 'none'))}
        options={arrowheads.map(head => [head, head.replaceAll('_', ' ').replace(/^./, char => char.toUpperCase())] as const)} change={value => setStyle(arrows, field, value as ObjectStyle['start_head'])}/>)}
      <NumberField label="Label position (%)" value={equalValue(arrows, item => (item.style?.label_position ?? .5) * 100)} min={0} max={100} change={value => setStyle(arrows, 'label_position', value / 100)}/>
    </section>}
    {!!text.length && <section className="canvas-inspector-section"><h3>Typography</h3>
      <BackgroundField name="Text" value={equalValue(text, item => item.style?.text_color ?? item.color ?? '#593628')} change={value => setStyle(text, 'text_color', value)}/>
      <SelectField label="Font family" value={equalValue(text, item => item.style?.font ?? 'sans')} options={[["hand", "Handwriting"], ["sans", "Sans serif"], ["serif", "Serif"], ["mono", "Monospace"]]} change={value => setStyle(text, 'font', value as ObjectStyle['font'])}/>
      <NumberField label="Text size" value={equalValue(text, item => item.font_size ?? 18)} min={8} max={128} change={value => update(text.map(item => ({ ...item, font_size: Math.round(value) })))}/>
      <SelectField label="Text alignment" value={equalValue(text, item => item.style?.align ?? (item.kind === 'text' ? 'left' : 'center'))} options={[["left", "Left"], ["center", "Center"], ["right", "Right"]]} change={value => setStyle(text, 'align', value as ObjectStyle['align'])}/>
      <SelectField label="Vertical alignment" value={equalValue(text, item => item.style?.vertical_align ?? 'middle')} options={[["top", "Top"], ["middle", "Middle"], ["bottom", "Bottom"]]} change={value => setStyle(text, 'vertical_align', value as ObjectStyle['vertical_align'])}/>
      <SelectField label="Text wrapping" value={equalValue(text, item => item.style?.auto_resize === false ? 'fixed' : 'auto')} options={[["auto", "Automatic"], ["fixed", "Fixed width"]]} change={value => setStyle(text, 'auto_resize', value === 'auto')}/>
    </section>}
    {!!opacity.length && <section className="canvas-inspector-section"><h3>Appearance</h3><NumberField label="Opacity (%)" value={equalValue(opacity, item => item.style?.opacity ?? 100)} min={0} max={100} change={value => setStyle(opacity, 'opacity', value)}/></section>}
  </>
}

export function GeometryInspector({ items, objects, update }: { items: CanvasObject[], objects: Map<string, CanvasObject>, update: (put: CanvasObject[]) => void }) {
  const all = items.filter(item => item.kind !== 'thread')
  const movable = all.filter(item => !item.locked)
  const transformable = movable.filter(item => transforms.includes(item.kind))
  const single = movable.length === 1 ? movable[0] : undefined
  const singleTransform = single && transforms.includes(single.kind) ? single : undefined
  const image = single?.kind === 'image' ? single : undefined
  const ellipse = single?.kind === 'ellipse' ? single : undefined
  const [aspect, setAspect] = useState(true)
  const selected = new Set(movable.map(item => item.id))
  function layer(direction: 'front' | 'back' | 'raise' | 'lower') {
    const ordered = [...objects.values()].filter(item => !['frame', 'thread'].includes(item.kind)).sort(layerOrder)
    if (direction === 'front' || direction === 'back') {
      const moving = ordered.filter(item => selected.has(item.id)), rest = ordered.filter(item => !selected.has(item.id))
      ordered.splice(0, ordered.length, ...(direction === 'front' ? [...rest, ...moving] : [...moving, ...rest]))
    } else {
      const reverse = direction === 'raise'
      for (let i = reverse ? ordered.length - 2 : 1; reverse ? i >= 0 : i < ordered.length; i += reverse ? -1 : 1) {
        const target = i + (reverse ? 1 : -1)
        if (selected.has(ordered[i]!.id) && !selected.has(ordered[target]!.id)) [ordered[i], ordered[target]] = [ordered[target]!, ordered[i]!]
      }
    }
    update(ordered.flatMap((item, i) => item.layer === i ? [] : [{ ...item, layer: i }]))
  }
  function distribute(axis: 'x' | 'y') {
    const size = axis === 'x' ? 'w' : 'h'
    const order = movable.map(item => ({ item, bounds: visibleBounds(item, objects) })).sort((a, b) => a.bounds[axis] - b.bounds[axis])
    const end = order.at(-1)!.bounds[axis] + order.at(-1)!.bounds[size]
    const gap = (end - order[0]!.bounds[axis] - order.reduce((sum, entry) => sum + entry.bounds[size], 0)) / (order.length - 1)
    let index = order[0]!.bounds[axis]
    const next = order.map(({ item, bounds }) => { const delta = index - bounds[axis]; index += bounds[size] + gap; return { ...item, [axis]: item[axis] + delta } })
    update(next)
  }
  function dimension(item: CanvasObject, axis: 'w' | 'h', value: number) {
    const other = axis === 'w' ? 'h' : 'w'
    const next = { ...item, [axis]: value, [other]: aspect && item[axis] > 0 ? item[other] * value / item[axis] : item[other] }
    if (item.points) next.points = item.points.map(([x, y], i) => [item.w ? x * next.w / item.w : next.w * i / Math.max(1, item.points!.length - 1), item.h ? y * next.h / item.h : next.h * i / Math.max(1, item.points!.length - 1)])
    update([next])
  }
  const angle = (value: number) => value * Math.PI / 180
  const degrees = (value: number) => value * 180 / Math.PI
  return <>
    {single && <section className="canvas-inspector-section"><h3>Position &amp; size</h3><div className="canvas-property-grid">
      {(['x', 'y'] as const).map(axis => <NumberField key={axis} label={axis.toUpperCase()} value={worldBounds(single, objects)[axis]} change={value => update([{ ...single, [axis]: single[axis] + value - worldBounds(single, objects)[axis] }])}/>)}
      {(['w', 'h'] as const).map(axis => <NumberField key={axis} label={axis === 'w' ? 'Width' : 'Height'} value={single[axis]} min={1} change={value => dimension(single, axis, value)}/>)}</div>
      {singleTransform && <NumberField label="Rotation (°)" value={degrees(singleTransform.angle ?? 0)} min={-360} max={360} change={value => update([{ ...singleTransform, angle: angle(value) }])}/>}
      <label className="canvas-property-check"><input type="checkbox" checked={aspect} onChange={event => setAspect(event.target.checked)}/> Lock aspect ratio</label>
    </section>}
    {!!all.length && <section className="canvas-inspector-section"><h3>Object</h3><div className="canvas-inspector-options">
      <button className={buttonClass} aria-label={all.every(item => item.locked) ? 'Unlock objects' : 'Lock objects'} title={all.every(item => item.locked) ? 'Unlock objects' : 'Lock objects'} onClick={() => update(all.map(item => ({ ...item, locked: !all.every(entry => entry.locked) })))}>{all.every(item => item.locked) ? <LockOpen/> : <Lock/>}</button>
      {!!transformable.length && <><button className={buttonClass} aria-label="Flip horizontal" title="Flip horizontal" onClick={() => update(transformable.map(item => ({ ...item, flip_x: !item.flip_x })))}><FlipHorizontal2/></button><button className={buttonClass} aria-label="Flip vertical" title="Flip vertical" onClick={() => update(transformable.map(item => ({ ...item, flip_y: !item.flip_y })))}><FlipVertical2/></button></>}
      </div><h3>Layer</h3><div className="canvas-inspector-options">{([['back', 'Send to back', ArrowDownToLine], ['lower', 'Send backward', ChevronDown], ['raise', 'Bring forward', ChevronUp], ['front', 'Bring to front', ArrowUpToLine]] as const).map(([direction, label, Icon]) => <button className={buttonClass} key={direction} aria-label={label} title={label} disabled={!movable.length} onClick={() => layer(direction)}><Icon/></button>)}</div>
      {movable.length >= 3 && <><h3>Distribute</h3><div className="canvas-inspector-options"><button className={buttonClass} aria-label="Distribute horizontally" title="Distribute horizontally" onClick={() => distribute('x')}><MoveHorizontal/></button><button className={buttonClass} aria-label="Distribute vertically" title="Distribute vertically" onClick={() => distribute('y')}><MoveVertical/></button></div></>}
    </section>}
    {ellipse && <section className="canvas-inspector-section"><h3>Ellipse</h3>
      <button className={buttonClass} onClick={() => update([{ ...ellipse, pie: ellipse.pie ? undefined : { start: 0, end: 2 * Math.PI * .35 } }])}>{ellipse.pie ? 'Restore full ellipse' : 'Convert to pie slice'}</button>
      {ellipse.pie && <><NumberField label="Start angle (°)" value={degrees(ellipse.pie.start)} min={-360} max={360} change={value => update([{ ...ellipse, pie: { ...ellipse.pie!, start: angle(value) } }])}/><NumberField label="End angle (°)" value={degrees(ellipse.pie.end)} min={-360} max={360} change={value => update([{ ...ellipse, pie: { ...ellipse.pie!, end: angle(value) } }])}/></>}
    </section>}
    {image && <section className="canvas-inspector-section"><h3>Image crop</h3>
      {(['x', 'y', 'w', 'h'] as const).map(field => { const crop = image.crop ?? { x: 0, y: 0, w: 1, h: 1 }; const labels = { x: 'Left crop (%)', y: 'Top crop (%)', w: 'Visible width (%)', h: 'Visible height (%)' }; return <NumberField key={field} label={labels[field]} min={field === 'w' || field === 'h' ? 1 : 0} max={field === 'w' ? (1 - crop.x) * 100 : field === 'h' ? (1 - crop.y) * 100 : field === 'x' ? (1 - crop.w) * 100 : (1 - crop.h) * 100} value={crop[field] * 100} change={value => update([{ ...image, crop: { ...crop, [field]: value / 100 } }])}/> })}
      <button className={buttonClass} onClick={() => update([{ ...image, crop: undefined }])}><RotateCcw/> Reset crop</button>
    </section>}
  </>
}

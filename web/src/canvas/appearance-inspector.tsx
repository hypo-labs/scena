import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronUp, FlipHorizontal2, FlipVertical2, Lock, LockOpen, MoveHorizontal, MoveVertical, RotateCcw, Pipette, Star } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import { convertShape, isGeometric } from './shape-actions'
import type { GeometricKind } from './shape-actions'
import { worldBounds } from './geometry'
import { cropImagePlacement, fullCrop } from './image-assets'
import { distributeObjects, flipObjects, reorderLayers } from './arrangement'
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
const favoriteKey = 'scena.canvas.favorite-colors'
const validHex = /^(?:transparent|#[a-f0-9]{3}|#[a-f0-9]{4}|#[a-f0-9]{6}|#[a-f0-9]{8})$/i
function colorShades(value: string | undefined) {
  if (!value || !/^#(?:[a-f0-9]{3}|[a-f0-9]{4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(value)) return []
  const hex = value.slice(1)
  const expanded = hex.length <= 4 ? [...hex].map(digit => digit + digit).join('') : hex
  const rgb = [0, 2, 4].map(index => parseInt(expanded.slice(index, index + 2), 16))
  return [-.65, -.4, -.2, .2, .4, .65].map(step => '#' + rgb.map(channel =>
    Math.round(channel + ((step < 0 ? 0 : 255) - channel) * Math.abs(step)).toString(16).padStart(2, '0')).join('') + expanded.slice(6))
}
function favoriteColors() {
  try { const values: unknown = JSON.parse(localStorage.getItem(favoriteKey) ?? '[]'); return Array.isArray(values) ? values.filter((value): value is string => typeof value === 'string' && validHex.test(value)).slice(0, 24) : [] } catch { return [] }
}
export function ColorField({ value, change, name = 'Background', samples = [], inputName }: { value?: string, change: (value: string) => void, name?: string, samples?: string[], inputName?: string }) {
  const [draft, setDraft] = useState(value ?? '')
  const [favorites, setFavorites] = useState(favoriteColors)
  const [error, setError] = useState('')
  useEffect(() => setDraft(value ?? ''), [value])
  useEffect(() => { const update = () => setFavorites(favoriteColors()); window.addEventListener('scena-color-favorites', update); return () => window.removeEventListener('scena-color-favorites', update) }, [])
  const color = value?.match(/^#[a-f\d]{6}$/i) ? value : '#ffcf4a'
  const EyeDropper = (window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }).EyeDropper
  function favorite() {
    if (!value || !validHex.test(value)) return
    const next = favorites.includes(value) ? favorites.filter(item => item !== value) : [value, ...favorites].slice(0, 24)
    setFavorites(next)
    try { localStorage.setItem(favoriteKey, JSON.stringify(next)); window.dispatchEvent(new Event('scena-color-favorites')) } catch { /* Session preference. */ }
  }
  function swatches(items: string[]) {
    return <div className="canvas-property-swatches">{items.map(item => <button type="button" key={item} aria-label={`${name} ${item}`} title={item} aria-pressed={item === value} style={{ backgroundColor: item }} data-transparent={item === 'transparent' || undefined} onClick={() => change(item)} />)}</div>
  }
  const boardColors = [...new Set(samples.filter(item => validHex.test(item) && !palette.includes(item) && !favorites.includes(item) && item !== 'transparent'))].slice(0, 18)
  return <div className="canvas-property-color"><div className="canvas-property-color-top"><label className="canvas-property"><span>{name}</span><input aria-label={inputName ?? name + ' color'} type="color" value={color} onChange={event => change(event.target.value)} /></label>
    <button type="button" className={buttonClass} aria-label={`Favorite ${name.toLowerCase()} color`} title="Favorite color" aria-pressed={!!value && favorites.includes(value)} disabled={!value || !validHex.test(value)} onClick={favorite}><Star fill={value && favorites.includes(value) ? 'currentColor' : 'none'} /></button>
    {EyeDropper && <button type="button" className={buttonClass} aria-label={`Pick ${name.toLowerCase()} color from screen`} title="Eyedropper" onClick={() => { setError(''); void new EyeDropper().open().then(result => change(result.sRGBHex)).catch(error => { if (error?.name !== 'AbortError') setError('Eyedropper unavailable.') }) }}><Pipette/></button>}</div>
    {swatches(['transparent', ...palette])}
    {!!colorShades(value).length && <details className="canvas-property-shades"><summary>Shades</summary>{swatches(colorShades(value))}</details>}
    {!!favorites.length && <><span className="canvas-property-caption">Favorites</span>{swatches(favorites.filter(value => !palette.includes(value) && value !== 'transparent'))}</>}
    {!!boardColors.length && <><span className="canvas-property-caption">On this canvas</span>{swatches(boardColors)}</>}
    <label className="canvas-property"><span>Hex / alpha</span><input aria-label={name + ' hex with alpha'} value={draft} placeholder="Mixed" onChange={event => setDraft(event.target.value)} onBlur={() => {
      if (validHex.test(draft)) change(draft)
      else setDraft(value ?? '')
    }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}/></label>{error && <p role="status">{error}</p>}
  </div>
}

const fontFavoriteKey = 'scena.canvas.favorite-fonts'
const validFontName = /^[\p{L}\p{N} ._-]{1,80}$/u
function loadFontFavorites() {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(fontFavoriteKey) ?? '[]')
    return Array.isArray(stored) ? stored.filter((name): name is string => typeof name === 'string' && validFontName.test(name)).slice(0, 12) : []
  } catch { return [] }
}

function LocalFontField({ value, change }: { value?: string, change: (value?: string) => void }) {
  const [draft, setDraft] = useState(value ?? '')
  const [fonts, setFonts] = useState(['Arial', 'Georgia', 'Times New Roman', 'Courier New', 'Inter', 'Helvetica', 'Verdana', 'Trebuchet MS', 'Comic Sans MS'])
  const [status, setStatus] = useState('')
  const [favorites, setFavorites] = useState(loadFontFavorites)
  useEffect(() => setDraft(value ?? ''), [value])
  const query = (window as unknown as { queryLocalFonts?: () => Promise<{ family: string }[]> }).queryLocalFonts
  function commit() {
    const name = draft.trim()
    if (!name) { change(undefined); return }
    if (validFontName.test(name)) { change(name); setStatus('') }
    else { setStatus('Use a font family name up to 80 characters.'); setDraft(value ?? '') }
  }
  return <div className="canvas-font-picker"><label className="canvas-property"><span>Custom font</span><input aria-label="Custom font family" list="canvas-local-fonts" value={draft} placeholder="Search installed fonts" onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }}/></label>
    <datalist id="canvas-local-fonts">{fonts.map(font => <option key={font} value={font}/>)}</datalist>
    <div className="canvas-font-example" style={{ fontFamily: value && validFontName.test(value) ? `"${value}", sans-serif` : undefined }}>Aa Bb · 0123</div>
    <button type="button" className={buttonClass} aria-label="Favorite font" disabled={!value} aria-pressed={!!value && favorites.includes(value)} onClick={() => {
      if (!value) return
      const next = favorites.includes(value) ? favorites.filter(font => font !== value) : [value, ...favorites].slice(0, 12)
      setFavorites(next)
      try { localStorage.setItem(fontFavoriteKey, JSON.stringify(next)) } catch { /* Keep session favorites. */ }
    }}><Star fill={value && favorites.includes(value) ? 'currentColor' : 'none'}/> Favorite font</button>
    {!!favorites.length && <div className="canvas-font-favorites" aria-label="Favorite fonts">{favorites.map(font => <button type="button" key={font} className={buttonClass} aria-pressed={font === value} onClick={() => change(font)} style={{ fontFamily: `"${font}", sans-serif` }}>{font}</button>)}</div>}
    {query && <button type="button" className={buttonClass} onClick={() => { void query().then(items => { setFonts([...new Set(items.map(item => item.family))].sort()); setStatus('Installed fonts loaded.') }).catch(() => setStatus('Installed font access is unavailable. Enter its name directly.')) }}>Find installed fonts</button>}
    {status && <p role="status">{status}</p>}
  </div>
}

export function AppearanceInspector({ items, update, samples }: { items: CanvasObject[], samples: string[], update: (put: CanvasObject[]) => void }) {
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
      <ColorField samples={samples} value={equalValue(filled, item => item.style?.background ?? (item.filled ? item.color ?? '#593628' : item.kind === 'note' ? item.color ?? '#ffcf4a' : 'transparent'))} change={value => setStyle(filled, 'background', value)}/>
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
      <ColorField samples={samples} name="Text" value={equalValue(text, item => item.style?.text_color ?? item.color ?? '#593628')} change={value => setStyle(text, 'text_color', value)}/>
      <SelectField label="Font family" value={equalValue(text, item => item.style?.font ?? 'sans')} options={[["hand", "Handwriting"], ["sans", "Sans serif"], ["serif", "Serif"], ["mono", "Monospace"]]} change={value => update(text.map(item => ({ ...item, style: { ...item.style, font: value as ObjectStyle['font'], font_name: undefined } })))}/>
      <LocalFontField value={equalValue(text, item => item.style?.font_name)} change={value => setStyle(text, 'font_name', value)}/>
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
  const [pieUnits, setPieUnits] = useState<'degrees' | 'percent'>('percent')
  const ids = all.map(item => item.id)
  function dimension(item: CanvasObject, axis: 'w' | 'h', value: number) {
    const other = axis === 'w' ? 'h' : 'w'
    const next = { ...item, [axis]: value, [other]: aspect && item[axis] > 0 ? item[other] * value / item[axis] : item[other] }
    if (item.points) next.points = item.points.map(([x, y], i) => [item.w ? x * next.w / item.w : next.w * i / Math.max(1, item.points!.length - 1), item.h ? y * next.h / item.h : next.h * i / Math.max(1, item.points!.length - 1)])
    update([next])
  }
  const angle = (value: number) => value * Math.PI / 180
  const degrees = (value: number) => value * 180 / Math.PI
  return <>
    {single?.kind === 'note' && single.created_at !== undefined && Number.isFinite(new Date(single.created_at).getTime()) && <p className="canvas-property-caption">Created {new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(single.created_at)}</p>}
    {single && <section className="canvas-inspector-section"><h3>Position &amp; size</h3><div className="canvas-property-grid">
      {(['x', 'y'] as const).map(axis => <NumberField key={axis} label={axis.toUpperCase()} value={worldBounds(single, objects)[axis]} change={value => update([{ ...single, [axis]: single[axis] + value - worldBounds(single, objects)[axis] }])}/>)}
      {(['w', 'h'] as const).map(axis => <NumberField key={axis} label={axis === 'w' ? 'Width' : 'Height'} value={single[axis]} min={1} change={value => dimension(single, axis, value)}/>)}</div>
      {singleTransform && <NumberField label="Rotation (°)" value={degrees(singleTransform.angle ?? 0)} min={-360} max={360} change={value => update([{ ...singleTransform, angle: angle(value) }])}/>}
      <label className="canvas-property-check"><input type="checkbox" checked={aspect} onChange={event => setAspect(event.target.checked)}/> Lock aspect ratio</label>
    </section>}
    {!!all.length && <section className="canvas-inspector-section"><h3>Object</h3><div className="canvas-inspector-options">
      <button className={buttonClass} aria-label={all.every(item => item.locked) ? 'Unlock objects' : 'Lock objects'} title={all.every(item => item.locked) ? 'Unlock objects' : 'Lock objects'} onClick={() => update(all.map(item => ({ ...item, locked: !all.every(entry => entry.locked) })))}>{all.every(item => item.locked) ? <LockOpen/> : <Lock/>}</button>
      {!!transformable.length && <><button className={buttonClass} aria-label="Flip horizontal" title="Flip horizontal" onClick={() => update(flipObjects(ids, objects, 'x'))}><FlipHorizontal2/></button><button className={buttonClass} aria-label="Flip vertical" title="Flip vertical" onClick={() => update(flipObjects(ids, objects, 'y'))}><FlipVertical2/></button></>}
      </div><h3>Layer</h3><div className="canvas-inspector-options">{([['back', 'Send to back', ArrowDownToLine], ['lower', 'Send backward', ChevronDown], ['raise', 'Bring forward', ChevronUp], ['front', 'Bring to front', ArrowUpToLine]] as const).map(([direction, label, Icon]) => <button className={buttonClass} key={direction} aria-label={label} title={label} disabled={!movable.length} onClick={() => update(reorderLayers(ids, objects, direction))}><Icon/></button>)}</div>
      {movable.length >= 3 && <><h3>Distribute</h3><div className="canvas-inspector-options"><button className={buttonClass} aria-label="Distribute horizontally" title="Distribute horizontally" onClick={() => update(distributeObjects(ids, objects, 'x'))}><MoveHorizontal/></button><button className={buttonClass} aria-label="Distribute vertically" title="Distribute vertically" onClick={() => update(distributeObjects(ids, objects, 'y'))}><MoveVertical/></button></div></>}
    </section>}
    {ellipse && <section className="canvas-inspector-section"><h3>Ellipse</h3>
      <button className={buttonClass} onClick={() => update([{ ...ellipse, pie: ellipse.pie ? undefined : { start: 0, end: 2 * Math.PI * .35 } }])}>{ellipse.pie ? 'Restore full ellipse' : 'Convert to pie slice'}</button>
      {ellipse.pie && <>
        <SelectField label="Pie angle units" value={pieUnits} options={[["percent", "Percent"], ["degrees", "Degrees"]]} change={value => setPieUnits(value as typeof pieUnits)}/>
        {(() => {
          const tau = Math.PI * 2
          const unit = pieUnits === 'percent' ? 100 : 360
          const suffix = pieUnits === 'percent' ? '%' : '°'
          const start = ((ellipse.pie.start % tau) + tau) % tau
          const sweep = Math.max(-tau, Math.min(tau, ellipse.pie.end - ellipse.pie.start))
          const changePie = (startAngle: number, sweepAngle: number) => {
            let normalized = ((startAngle % tau) + tau) % tau
            if (normalized + sweepAngle > tau) normalized -= tau
            update([{ ...ellipse, pie: Math.abs(sweepAngle) >= tau ? undefined : { start: normalized, end: normalized + sweepAngle } }])
          }
          return <><NumberField label={`Start angle (${suffix})`} value={start / tau * unit} min={0} max={unit} step={.01} change={value => changePie(value / unit * tau, sweep)}/>
            <NumberField label={`Sweep (${suffix})`} value={sweep / tau * unit} min={-unit} max={unit} step={.01} change={value => changePie(start, value / unit * tau)}/></>
        })()}
      </>}
    </section>}
    {image && <section className="canvas-inspector-section"><h3>Image crop</h3>
      {(['x', 'y', 'w', 'h'] as const).map(field => { const crop = image.crop ?? fullCrop; const labels = { x: 'Left crop (%)', y: 'Top crop (%)', w: 'Visible width (%)', h: 'Visible height (%)' }; return <NumberField key={field} label={labels[field]} min={field === 'w' || field === 'h' ? 1 : 0} max={field === 'w' ? (1 - crop.x) * 100 : field === 'h' ? (1 - crop.y) * 100 : field === 'x' ? (1 - crop.w) * 100 : (1 - crop.h) * 100} value={crop[field] * 100} change={value => update([cropImagePlacement(image, { ...crop, [field]: value / 100 })])}/> })}
      <button className={buttonClass} onClick={() => update([cropImagePlacement(image, fullCrop)])}><RotateCcw/> Reset crop</button>
    </section>}
  </>
}

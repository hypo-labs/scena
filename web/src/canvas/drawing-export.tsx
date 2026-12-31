import { instanceName } from '../instance'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { Mark, markProps } from './marks'
import kalamUrl from '@fontsource/kalam/files/kalam-latin-400-normal.woff2?url'
import { clippedBounds, clippingFrame, line, labelBounds, worldBounds } from './geometry'
import type { Bounds, CanvasObject, ObjectStyle } from './model'
import type { DrawingAsset } from './interchange'
import { portableLink } from './portable-link'
import { embedPngDrawing, embedSvgDrawing } from './drawing-metadata'

export type ImageExportOptions = { background: boolean, backgroundColor?: string, dark: boolean, padding: number, scale: number, scene?: unknown, watermark?: boolean, frame?: Bounds } & ExportProgress
import { clipboardMaxPixels, tiledPng, type ExportProgress } from './tiled-png'
const vectorKinds = new Set(['rect', 'ellipse', 'diamond', 'line', 'arrow', 'connection', 'draw'])
const exportableKinds = new Set([...vectorKinds, 'note', 'text', 'frame', 'image', 'embed'])
type ExportStyle = ObjectStyle
type Styled = CanvasObject

export function exportable(objects: CanvasObject[]) { return objects.filter(object => exportableKinds.has(object.kind)) }

export function exportBounds(objects: CanvasObject[], byId: Map<string, CanvasObject>, padding: number, frame?: Bounds): Bounds {
  const bounds = frame ? [frame] : objects.flatMap(object => clippedBounds(object, byId) ?? [])
  if (!bounds.length) throw Error('Select at least one visible drawing element to export.')
  const x = Math.min(...bounds.map(box => box.x)) - padding
  const y = Math.min(...bounds.map(box => box.y)) - padding
  const right = Math.max(...bounds.map(box => box.x + box.w)) + padding
  const bottom = Math.max(...bounds.map(box => box.y + box.h)) + padding
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) }
}
function transform(object: Styled, bounds: Bounds) {
  const cx = bounds.x + bounds.w / 2, cy = bounds.y + bounds.h / 2
  return `translate(${cx} ${cy}) rotate(${(object.angle ?? 0) * 180 / Math.PI}) scale(${object.flip_x ? -1 : 1} ${object.flip_y ? -1 : 1}) translate(${-cx} ${-cy})`
}
function textColor(object: Styled, dark: boolean) { return object.style?.text_color ?? object.color ?? (dark ? '#f1b18d' : '#593628') }
function textFont(style?: ExportStyle) {
  if (style?.font_name && /^[\p{L}\p{N} ._-]{1,80}$/u.test(style.font_name)) return `"${style.font_name}", Arial, sans-serif`
  return style?.font === 'hand' ? 'Kalam, cursive' : style?.font === 'mono' ? 'monospace' : style?.font === 'serif' ? 'Georgia, serif' : 'Arial, sans-serif'
}
function labelLines(text: string, bounds: Bounds, size: number, font: string) {
  const measure = document.createElement('canvas').getContext('2d')!
  measure.font = `${size}px ${font}`
  return text.split('\n').flatMap(line => {
    if (measure.measureText(line).width <= bounds.w) return [line]
    const wrapped: string[] = []
    let current = ''
    for (const word of line.split(/(\s+)/)) {
      if (current && measure.measureText(current + word).width > bounds.w) { wrapped.push(current.trimEnd()); current = '' }
      if (measure.measureText(word).width > bounds.w) {
        for (const char of word) {
          if (current && measure.measureText(current + char).width > bounds.w) { wrapped.push(current); current = '' }
          current += char
        }
      } else current += word
    }
    wrapped.push(current.trimEnd())
    return wrapped
  })
}
function Label({ object, bounds, dark, shape }: { object: Styled, bounds: Bounds, dark: boolean, shape?: boolean }) {
  if (!object.text) return null
  const style = object.style, font = textFont(style), size = object.font_size ?? 18
  const inset = shape ? object.kind === 'diamond' ? .5 : object.kind === 'ellipse' ? .7 : .92 : .95
  const box = { ...bounds, w: bounds.w * inset, x: bounds.x + bounds.w * (1 - inset) / 2 }
  const lines = labelLines(object.text, box, size, font)
  const firstLetter = object.text.match(/\p{L}/u)?.[0] ?? ''
  const rtl = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u.test(firstLetter)
  const align = style?.align ?? (shape ? 'center' : rtl ? 'right' : 'left')
  const anchor = align === 'center' ? 'middle' : (align === 'left') !== rtl ? 'start' : 'end'
  const x = align === 'left' ? box.x : align === 'right' ? box.x + box.w : box.x + box.w / 2
  const top = style?.vertical_align === 'bottom' ? box.y + box.h - lines.length * size * 1.25 : style?.vertical_align === 'top' || !shape ? box.y : box.y + (box.h - lines.length * size * 1.25) / 2
  return <text x={x} y={top + size} fill={textColor(object, dark)} textAnchor={anchor} direction={rtl ? "rtl" : "ltr"} unicodeBidi="plaintext" fontSize={size} fontFamily={font}>
    {lines.map((line, i) => <tspan key={i} x={x} dy={i ? size * 1.25 : 0}>{line}</tspan>)}
  </text>
}

export async function renderDrawingSvg(objects: CanvasObject[], universe: Map<string, CanvasObject>, assets: (digest: string) => Promise<DrawingAsset>, options: ImageExportOptions) {
  const items = exportable(objects) as Styled[]
  const bounds = exportBounds(items, universe, options.padding, options.frame)
  const width = Math.ceil(bounds.w * options.scale), height = Math.ceil(bounds.h * options.scale)
  const frames = [...new Map(items.flatMap(item => { const frame = clippingFrame(item, universe); return frame ? [[frame.id, frame] as const] : [] })).values()]
  const foreground = options.dark ? '#f5ebe2' : '#382820'
  const background = options.backgroundColor ?? (options.dark ? '#211e1b' : '#ffffff')
  const elements: ReactNode[] = []
  // Export actual mark paths from the canvas renderer. Use the same frame clip
  // and coordinate conversion for all marks, labels and images.
  const defs = <defs>{frames.map(frame => <clipPath key={frame.id} id={'export-frame-' + frame.id}>
    <rect x={frame.x} y={frame.y} width={frame.w} height={frame.h} />
  </clipPath>)}</defs>
  for (const object of items.sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0))) {
    const box = worldBounds(object, universe)
    const clip = clippingFrame(object, universe)
    let content: ReactNode
    if (vectorKinds.has(object.kind)) {
      const edge = line(object)
      const labelBox = labelBounds(object, universe)
      content = <><Mark {...markProps(object, universe)} />{object.text && <g transform={edge ? undefined : transform(object, box)} opacity={(object.style?.opacity ?? 100) / 100}><Label object={object} bounds={labelBox} dark={options.dark} shape /></g>}</>
    } else if (object.kind === 'image' && object.image) {
      const image = await assets(object.image)
      const crop = object.crop
      const rect = crop ? { x: box.x - crop.x / crop.w * box.w, y: box.y - crop.y / crop.h * box.h,
        w: box.w / crop.w, h: box.h / crop.h } : box
      content = <g transform={transform(object, box)} opacity={(object.style?.opacity ?? 100) / 100}>
        <svg x={box.x} y={box.y} width={box.w} height={box.h} viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} overflow="hidden">
          <image href={image.dataURL} x={rect.x} y={rect.y} width={rect.w} height={rect.h} preserveAspectRatio="none" />
        </svg>
      </g>
    } else if (object.kind === 'frame') {
      content = <><rect x={box.x} y={box.y} width={box.w} height={box.h} fill="none" stroke={foreground} strokeWidth="1" opacity=".4" /><text x={box.x + 6} y={box.y + 18} fill={foreground} fontSize="14" fontFamily="Arial, sans-serif">{object.text ?? 'Frame'}</text></>
    } else if (object.kind === 'embed') {
      content = <g transform={transform(object, box)}><rect x={box.x} y={box.y} width={box.w} height={box.h} fill={background} stroke={foreground} /><text x={box.x + 12} y={box.y + 28} fontSize="16" fill={foreground}>Web embed</text><Label object={{ ...object, text: portableLink(object.link) }} bounds={{ ...box, y: box.y + 32 }} dark={options.dark}/></g>
    } else {
      content = <g transform={transform(object, box)} opacity={(object.style?.opacity ?? 100) / 100}>
        {object.kind === 'note' && <rect x={box.x} y={box.y} width={box.w} height={box.h} rx="4" fill={object.style?.background ?? object.color ?? '#ffcf4a'}/>}<Label object={object.kind === 'note' ? { ...object, color: '#382820' } : object} bounds={box} dark={options.dark} shape={object.kind === 'note'} />
      </g>
    }
    elements.push(<g key={object.id} clipPath={clip && `url(#export-frame-${clip.id})`}>{content}</g>)
  }
  const font = items.some(object => object.style?.font === 'hand') ? await fetch(kalamUrl).then(response => response.blob()).then(blob => new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = reject; reader.readAsDataURL(blob) })) : undefined
  const svg = renderToStaticMarkup(<svg xmlns="http://www.w3.org/2000/svg" width={width} height={height} viewBox={`${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}`} style={{ '--drawing-stroke': foreground } as React.CSSProperties}>
    {font && <style>{`@font-face{font-family:Kalam;src:url(${font}) format('woff2');font-weight:400}`}</style>}{defs}{options.background && <rect x={bounds.x} y={bounds.y} width={bounds.w} height={bounds.h} fill={background}/ >}{elements}{options.watermark && <text x={bounds.x + bounds.w - 12} y={bounds.y + bounds.h - 12} fontSize="12" fontFamily="Arial, sans-serif" textAnchor="end" fill={foreground}>{instanceName}</text>}
  </svg>)
  return { svg, width, height, bounds }
}

export async function drawingImage(objects: CanvasObject[], universe: Map<string, CanvasObject>, assets: (digest: string) => Promise<DrawingAsset>, options: ImageExportOptions, format: 'svg' | 'png') {
  const { svg, width, height, bounds } = await renderDrawingSvg(objects, universe, assets, options)
  options.signal?.throwIfAborted()
  if (format === 'svg') return new Blob([options.scene ? await embedSvgDrawing(svg, options.scene) : svg], { type: 'image/svg+xml' })
  if (width * height > clipboardMaxPixels || width > 16_384 || height > 16_384) {
    const blob = await tiledPng(svg, bounds, width, height, options)
    return options.scene ? embedPngDrawing(blob, options.scene) : blob
  }
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    canvas.getContext('2d')!.drawImage(image, 0, 0, width, height)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw Error('Could not create the PNG. Try a smaller scale.')
    options.signal?.throwIfAborted()
    options.progress?.(1)
    return options.scene ? embedPngDrawing(blob, options.scene) : blob
  } finally { URL.revokeObjectURL(url) }
}

import type { Bounds } from './model'
import { pngChunk, pngSignature } from './drawing-metadata'

export const clipboardMaxPixels = 40_000_000
export const maxExportPixels = 300_000_000
// Each tile decodes the whole SVG. Use wider tiles to avoid repeated parses.
// The band byte limit still caps each tile at 8 MiB of RGBA pixels.
const tileWidth = 8192
const maxRows = 2048
const bandBytes = 8 * 1024 * 1024

export type ExportProgress = { signal?: AbortSignal, progress?: (ratio: number) => void }

function yieldToInput() {
  return new Promise<void>(resolve => setTimeout(resolve, 0))
}

async function drawTile(svg: string, bounds: Bounds, width: number, height: number, canvas: HTMLCanvasElement) {
  const opening = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${bounds.x} ${bounds.y} ${bounds.w} ${bounds.h}" preserveAspectRatio="none"`
  const tile = svg.replace(/^<svg[^>]*?viewBox="[^"]*"/, opening)
  const url = URL.createObjectURL(new Blob([tile], { type: 'image/svg+xml' }))
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    await yieldToInput()
    canvas.width = width; canvas.height = height
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    context.drawImage(image, 0, 0)
    return context.getImageData(0, 0, width, height).data
  } finally { URL.revokeObjectURL(url) }
}

// PNG requires raster rows in order. Render one band in tiles, interleave its
// RGBA scanlines, then stream through the browser's zlib encoder. No full-size
// bitmap is allocated, even if the output exceeds browser canvas limits.
export async function tiledPng(svg: string, bounds: Bounds, width: number, height: number, options: ExportProgress = {}) {
  if (width * height > maxExportPixels || width > 100_000 || height > 100_000) throw Error('This PNG exceeds the export limit (300 megapixels or 100,000 pixels per side). Reduce scale or export SVG.')
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width); view.setUint32(4, height)
  header[8] = 8; header[9] = 6 // 8-bit RGBA
  const parts: BlobPart[] = [new Uint8Array(pngSignature), pngChunk('IHDR', header)]
  const stream = new CompressionStream('deflate')
  const writer = stream.writable.getWriter()
  const reading = (async () => {
    const reader = stream.readable.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        parts.push(pngChunk('IDAT', value))
      }
    } finally { reader.releaseLock() }
  })()
  // Attach a rejection handler immediately, including when cancellation aborts zlib.
  void reading.catch(() => {})
  const canvas = document.createElement('canvas')
  const stride = width * 4 + 1
  const rows = Math.max(1, Math.min(maxRows, Math.floor(bandBytes / stride)))
  const sx = bounds.w / width, sy = bounds.h / height
  try {
    for (let y = 0; y < height; y += rows) {
      const h = Math.min(rows, height - y)
      const band = new Uint8Array(stride * h)
      for (let x = 0; x < width; x += tileWidth) {
        options.signal?.throwIfAborted()
        const w = Math.min(tileWidth, width - x)
        const pixels = await drawTile(svg, { x: bounds.x + x * sx, y: bounds.y + y * sy, w: w * sx, h: h * sy }, w, h, canvas)
        for (let row = 0; row < h; row++) band.set(pixels.subarray(row * w * 4, (row + 1) * w * 4), row * stride + 1 + x * 4)
        await yieldToInput()
      }
      options.signal?.throwIfAborted()
      await writer.write(band)
      options.progress?.((y + h) / height)
      // Let progress and input render before decoding the next strip.
      await yieldToInput()
    }
    await writer.close()
    await reading
    options.signal?.throwIfAborted()
    parts.push(pngChunk('IEND', new Uint8Array()))
    return new Blob(parts, { type: 'image/png' })
  } catch (error) {
    await writer.abort(error).catch(() => {})
    await reading.catch(() => {})
    throw error
  } finally { canvas.width = canvas.height = 0 }
}

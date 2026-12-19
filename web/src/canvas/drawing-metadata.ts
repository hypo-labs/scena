// Excalidraw's public image interchange uses a PNG tEXt chunk or SVG comment
// carrying the scene JSON in a byte-string envelope. The files remain ordinary
// images and do not need to execute any script to recover their drawing.
const mime = 'application/vnd.excalidraw+json'
const maxBytes = 96 * 1024 * 1024
const encoder = new TextEncoder()
const decoder = new TextDecoder()
export const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10]

function binary(bytes: Uint8Array) {
  let output = ''
  for (let i = 0; i < bytes.length; i += 16_384) output += String.fromCharCode(...bytes.subarray(i, i + 16_384))
  return output
}
function bytes(value: string) {
  return Uint8Array.from(value, char => char.charCodeAt(0))
}
async function decodePayload(payload: string): Promise<unknown> {
  const scene = JSON.parse(payload)
  if (scene?.type === 'excalidraw') return scene
  if (scene?.encoding !== 'bstring' || typeof scene.encoded !== 'string') throw Error('Invalid embedded drawing data.')
  if (!scene.compressed) return JSON.parse(decoder.decode(bytes(scene.encoded)))
  const stream = new Blob([bytes(scene.encoded)]).stream().pipeThrough(new DecompressionStream('deflate'))
  const reader = stream.getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) throw Error('Embedded drawing exceeds the file limit.')
      parts.push(new Uint8Array(value))
    }
  } finally { await reader.cancel() }
  return JSON.parse(await new Blob(parts).text())
}
async function encodePayload(scene: unknown) {
  const compressed = new Blob([JSON.stringify(scene)]).stream().pipeThrough(new CompressionStream('deflate'))
  const data = new Uint8Array(await new Response(compressed).arrayBuffer())
  return JSON.stringify({ version: '1', encoding: 'bstring', compressed: true, encoded: binary(data) })
}

export async function svgDrawing(svg: string) {
  if (!svg.includes('payload-type:' + mime)) return undefined
  const startMarker = '<!-- payload-start -->'
  const start = svg.indexOf(startMarker)
  const end = svg.indexOf('<!-- payload-end -->', start + startMarker.length)
  if (start === -1 || end === -1) throw Error('Invalid SVG drawing data.')
  const data = atob(svg.slice(start + startMarker.length, end).trim())
  const version = svg.match(/<!-- payload-version:(\d+) -->/)?.[1] ?? '1'
  return decodePayload(version === '1' ? decoder.decode(bytes(data)) : data)
}

export async function embedSvgDrawing(svg: string, scene: unknown) {
  const payload = btoa(binary(encoder.encode(await encodePayload(scene))))
  // Base64 contains no closing comment or element sequences.
  const metadata = '<!-- payload-type:' + mime + ' --><!-- payload-version:1 --><!-- payload-start -->' + payload + '<!-- payload-end -->'
  const end = svg.lastIndexOf('</svg>')
  if (end < 0) throw Error('Invalid SVG image.')
  return svg.slice(0, end) + metadata + svg.slice(end)
}

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let checksum = byte
  for (let bit = 0; bit < 8; bit++) checksum = (checksum >>> 1) ^ (checksum & 1 ? 0xedb88320 : 0)
  return checksum
})
function crc(data: Uint8Array) {
  let checksum = 0xffffffff
  for (const byte of data) checksum = (checksum >>> 8) ^ crcTable[(checksum ^ byte) & 255]!
  return (checksum ^ 0xffffffff) >>> 0
}
export function pngChunk(type: string, data: Uint8Array<ArrayBufferLike>) {
  const chunk = new Uint8Array(data.length + 12)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length)
  chunk.set(encoder.encode(type), 4)
  chunk.set(data, 8)
  view.setUint32(chunk.length - 4, crc(chunk.subarray(4, -4)))
  return chunk
}

function pngChunks(data: Uint8Array<ArrayBuffer>) {
  if (!pngSignature.every((byte, index) => data[index] === byte)) throw Error('Invalid PNG signature.')
  const view = new DataView(data.buffer)
  const chunks: { offset: number, end: number, type: string, data: Uint8Array<ArrayBuffer> }[] = []
  for (let offset = 8; offset + 12 <= data.length;) {
    const length = view.getUint32(offset)
    const end = offset + 12 + length
    if (end > data.length) throw Error('Invalid PNG chunk.')
    const type = binary(data.subarray(offset + 4, offset + 8))
    chunks.push({ offset, end, type, data: data.subarray(offset + 8, end - 4) })
    if (type === 'IEND') return chunks
    offset = end
  }
  throw Error('PNG end chunk is missing.')
}

export async function pngDrawing(blob: Blob) {
  const data = new Uint8Array(await blob.arrayBuffer())
  for (const chunk of pngChunks(data)) {
    if (chunk.type !== 'tEXt') continue
    const separator = chunk.data.indexOf(0)
    if (separator < 0 || binary(chunk.data.subarray(0, separator)) !== mime) continue
    if (new DataView(data.buffer).getUint32(chunk.end - 4) !== crc(data.subarray(chunk.offset + 4, chunk.end - 4))) throw Error('PNG drawing data is damaged.')
    return decodePayload(binary(chunk.data.subarray(separator + 1)))
  }
  return undefined
}

export async function embedPngDrawing(blob: Blob, scene: unknown) {
  const signature = new Uint8Array(await blob.slice(0, 8).arrayBuffer())
  if (!pngSignature.every((byte, index) => signature[index] === byte)) throw Error('Invalid PNG signature.')
  const end = blob.size - 12
  const tail = new Uint8Array(await blob.slice(end).arrayBuffer())
  if (tail.length !== 12 || binary(tail.subarray(4, 8)) !== 'IEND') throw Error('PNG end chunk is missing.')
  const chunk = pngChunk('tEXt', bytes(mime + '\0' + await encodePayload(scene)))
  return new Blob([blob.slice(0, end), chunk, blob.slice(end)], { type: 'image/png' })
}

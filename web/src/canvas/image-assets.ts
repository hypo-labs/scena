import type { Session } from '../access/hosted-api'
import type { DrawingAsset } from './interchange'
import { shareHeaders } from './share'

export const imageTypes = 'image/png,image/jpeg,image/webp,image/svg+xml,image/gif,image/bmp,image/x-icon,image/vnd.microsoft.icon,image/avif'
const maximumBytes = 16 * 1024 * 1024

async function loadBitmap(blob: Blob) {
  try { return await createImageBitmap(blob) } catch {
    // SVG, ICO and some other formats may be available only through the
    // browser image decoder. Image documents do not execute SVG scripts.
    const url = URL.createObjectURL(blob)
    try {
      const image = new Image()
      image.src = url
      await image.decode()
      const { naturalWidth, naturalHeight } = image
      const scale = Math.min(1, 4000 / Math.max(naturalWidth, naturalHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(naturalHeight * scale))
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
      return createImageBitmap(canvas)
    } finally { URL.revokeObjectURL(url) }
  }
}

export async function normalizeImage(file: Blob) {
  if (!imageTypes.split(',').includes(file.type) || file.size > maximumBytes) {
    throw Error('Choose a supported image up to 16 MB.')
  }
  const bitmap = await loadBitmap(file)
  try {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')!
    for (const extent of [4000, 3072, 2048, 1536, 1024]) {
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

export function imageData(asset: DrawingAsset): Blob {
  if (!imageTypes.split(',').includes(asset.mimeType) || asset.dataURL.length > maximumBytes * 2) throw Error('The drawing contains an unsupported or oversized image.')
  const separator = asset.dataURL.indexOf(',')
  const prefix = asset.dataURL.slice(0, separator)
  if (separator === -1 || !prefix.startsWith('data:' + asset.mimeType)) throw Error('The drawing has an invalid image data URL.')
  const data = asset.dataURL.slice(separator + 1)
  const content = prefix.endsWith(';base64') ? Uint8Array.from(atob(data), byte => byte.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(data))
  return new Blob([content], { type: asset.mimeType })
}

export async function uploadImage(board: string, session: Session | undefined, png: Blob) {
  const response = await fetch('/api/boards/' + encodeURIComponent(board) + '/images', {
    method: 'POST', body: png, signal: AbortSignal.timeout(30_000),
    headers: { ...shareHeaders(board), 'Content-Type': 'image/png', ...(session && { 'X-Scena-CSRF': session.csrf_token }) },
  })
  if (response.status === 413) throw Error('Image storage is full for this canvas.')
  if (!response.ok) throw Error('Upload failed. Check your connection and editing access.')
  const { image } = await response.json()
  if (typeof image !== 'string' || !/^[a-f0-9]{64}$/.test(image)) throw Error('Invalid image upload response.')
  return image
}

export async function uploadDrawingAsset(board: string, session: Session | undefined, asset: DrawingAsset) {
  const { png } = await normalizeImage(imageData(asset))
  return uploadImage(board, session, png)
}

export async function readDrawingAsset(board: string, digest: string): Promise<DrawingAsset> {
  const response = await fetch('/api/boards/' + encodeURIComponent(board) + '/images/' + encodeURIComponent(digest), {
    headers: shareHeaders(board), signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw Error('An image is unavailable. Check its editing access.')
  const blob = await response.blob()
  const dataURL = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(blob)
  })
  return { dataURL, mimeType: blob.type || 'image/png' }
}

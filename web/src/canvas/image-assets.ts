import type { Session } from '../access/hosted-api'
import type { DrawingAsset } from './interchange'
import { shareHeaders } from './share'
import { transformedPoint } from './geometry'
import type { Bounds, CanvasObject } from './model'

export { imageTypes, imageData } from './drawing-data'
import { imageTypes, imageData, maximumBytes } from './drawing-data'

export const fullCrop: Bounds = { x: 0, y: 0, w: 1, h: 1 }

export function cropImagePlacement(object: CanvasObject, crop: Bounds): CanvasObject {
  const before = object.crop ?? fullCrop
  const fullWidth = object.w / before.w
  const fullHeight = object.h / before.h
  const width = crop.w * fullWidth
  const height = crop.h * fullHeight
  const center = transformedPoint({ x: object.x + (crop.x - before.x) * fullWidth + width / 2,
    y: object.y + (crop.y - before.y) * fullHeight + height / 2 }, object, object)
  return { ...object, crop: crop.x === 0 && crop.y === 0 && crop.w === 1 && crop.h === 1 ? undefined : crop,
    x: center.x - width / 2, y: center.y - height / 2, w: width, h: height }
}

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
      const scale = Math.min(1, 4096 / Math.max(naturalWidth, naturalHeight))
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
    for (const extent of [4096, 3072, 2048, 1536, 1024]) {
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

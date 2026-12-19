import type { DrawingAsset } from './interchange'

export const imageTypes = 'image/png,image/jpeg,image/webp,image/svg+xml,image/gif,image/bmp,image/x-icon,image/vnd.microsoft.icon,image/avif'
export const maximumBytes = 16 * 1024 * 1024

export function imageData(asset: DrawingAsset): Blob {
  if (!imageTypes.split(',').includes(asset.mimeType) || asset.dataURL.length > maximumBytes * 2) throw Error('The drawing contains an unsupported or oversized image.')
  const separator = asset.dataURL.indexOf(',')
  const prefix = asset.dataURL.slice(0, separator)
  if (separator === -1 || prefix !== 'data:' + asset.mimeType && prefix !== 'data:' + asset.mimeType + ';base64' && prefix !== 'data:' + asset.mimeType + ';charset=utf-8' && prefix !== 'data:' + asset.mimeType + ';charset=utf-8;base64') throw Error('The drawing has an invalid image data URL.')
  const data = asset.dataURL.slice(separator + 1)
  const content = prefix.endsWith(';base64') ? Uint8Array.from(atob(data), byte => byte.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(data))
  if (content.byteLength > maximumBytes) throw Error('The drawing contains an oversized image.')
  return new Blob([content], { type: asset.mimeType })
}


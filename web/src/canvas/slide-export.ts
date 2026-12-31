import { instanceName } from '../instance'
import { requestId } from '../request-id'
import instrumentSans from '../assets/instrument-sans.woff2?inline'

type CaptureDevices = MediaDevices & {
  setCaptureHandleConfig?: (config: { handle: string, exposeOrigin: boolean, permittedOrigins: string[] }) => void
}
type CaptureTrack = MediaStreamTrack & { getCaptureHandle?: () => { handle: string, origin?: string } | null }

async function canvasData(canvas: HTMLCanvasElement) {
  return canvas.toDataURL('image/png')
}

function rasterSize(width: number, height: number) {
  const scale = Math.min(2, 1800 / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

// A browser can rasterize the exact DOM and SVG scene when all content is
// native. Copy computed styles and bitmap pixels into a self-contained SVG.
export async function rasterizeSlide(element: HTMLElement) {
  const bounds = element.getBoundingClientRect()
  const copied = element.cloneNode(true) as HTMLElement
  const originals = [element, ...element.querySelectorAll<HTMLElement | SVGElement>('*')]
  const clones = [copied, ...copied.querySelectorAll<HTMLElement | SVGElement>('*')]
  for (let index = 0; index < originals.length; index++) {
    const original = originals[index]!
    const clone = clones[index]!
    const style = getComputedStyle(original)
    for (const property of style) {
      if (!/^(?:background|border|box-|clip|color|display|fill|flex|font|gap|height|inset|left|letter|line|margin|mask|opacity|overflow|padding|position|right|stroke|text|top|transform|visibility|white-space|width|word|z-index|align|justify|bottom|paint-order)/.test(property)) continue
      const value = style.getPropertyValue(property)
      clone.style.setProperty(property, property === 'clip-path' ? value.replace(/url\("[^"]*#([^"]+)"\)/g, 'url(#$1)') : value)
    }
    if (original instanceof HTMLCanvasElement) {
      const image = document.createElement('img')
      image.style.cssText = clone.style.cssText
      image.src = await canvasData(original)
      clone.replaceWith(image)
    }
  }
  copied.style.position = 'relative'
  copied.style.left = '0px'
  copied.style.top = '0px'
  copied.style.margin = '0px'
  copied.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml')
  const serialized = new XMLSerializer().serializeToString(copied)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${bounds.width}" height="${bounds.height}"><style>@font-face{font-family:"Instrument Sans";src:url("${instrumentSans}") format("woff2");font-weight:400 700;}</style><foreignObject x="0" y="0" width="100%" height="100%">${serialized}</foreignObject></svg>`
  const image = new Image()
  image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await image.decode()
  const canvas = document.createElement('canvas')
  const size = rasterSize(bounds.width, bounds.height)
  canvas.width = size.width
  canvas.height = size.height
  canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvasData(canvas)
}

// HTML previews use sandboxed isolated frames. Only an explicitly authorized
// capture of this very tab can include their actual pixels in a local export.
export async function openSlideCapture() {
  const devices = navigator.mediaDevices as CaptureDevices | undefined
  if (!devices?.setCaptureHandleConfig || !devices.getDisplayMedia) {
    throw new Error(`To export slides containing live HTML, open ${instanceName} in Chromium on HTTPS or localhost.`)
  }
  const handle = requestId()
  devices.setCaptureHandleConfig({ handle, exposeOrigin: true, permittedOrigins: [location.origin] })
  let stream: MediaStream | undefined
  const close = () => {
    for (const track of stream?.getTracks() ?? []) track.stop()
    devices.setCaptureHandleConfig?.({ handle: '', exposeOrigin: false, permittedOrigins: [] })
  }
  try {
    stream = await devices.getDisplayMedia({ video: { displaySurface: 'browser' }, audio: false,
      preferCurrentTab: true } as DisplayMediaStreamOptions)
    const track = stream.getVideoTracks()[0] as CaptureTrack
    if (track?.getCaptureHandle?.()?.handle !== handle) {
      throw new Error(`Select the current ${instanceName} tab to export your slides.`)
    }
    const video = document.createElement('video')
    video.srcObject = stream
    video.muted = true
    await video.play()
    return {
      close,
      async capture(element: HTMLElement) {
        function requireCurrentTab() {
          if (track.readyState !== 'live' || track.muted || track.getCaptureHandle?.()?.handle !== handle) {
            throw new Error('Tab capture ended. Try exporting again.')
          }
        }
        requireCurrentTab()
        // A small compositor change outside the slide ensures a static page
        // produces a fresh frame. Never substitute an older frame on timeout.
        const stage = element.closest('.frame-export-stage')
        if (!stage || !element.isConnected) throw Error('The export slide is no longer visible.')
        const marker = document.createElement('span')
        marker.setAttribute('aria-hidden', 'true')
        marker.className = 'frame-capture-marker'
        const requestedAt = performance.now()
        try {
          await new Promise<void>((resolve, reject) => {
            let callback = 0
            const timer = window.setTimeout(() => {
              video.cancelVideoFrameCallback(callback)
              reject(Error('The tab did not supply a fresh frame. Try exporting again.'))
            }, 2500)
            function check(_now: number, metadata: VideoFrameCallbackMetadata) {
              if (metadata.presentationTime < requestedAt) { callback = video.requestVideoFrameCallback(check); return }
              window.clearTimeout(timer)
              resolve()
            }
            callback = video.requestVideoFrameCallback(check)
            stage.append(marker)
          })
          requireCurrentTab()
          if (!element.isConnected || !stage.isConnected) throw Error('The export slide is no longer visible.')
        } finally { marker.remove() }
        const bounds = element.getBoundingClientRect()
        if (bounds.width <= 0 || bounds.height <= 0 || bounds.left < 0 || bounds.top < 0 || bounds.right > window.innerWidth + .5 || bounds.bottom > window.innerHeight + .5 || !video.videoWidth || !video.videoHeight) {
          throw Error('The export slide is outside the captured viewport.')
        }
        const scaleX = video.videoWidth / window.innerWidth
        const scaleY = video.videoHeight / window.innerHeight
        const canvas = document.createElement('canvas')
        canvas.width = Math.round(bounds.width * scaleX)
        canvas.height = Math.round(bounds.height * scaleY)
        canvas.getContext('2d')!.drawImage(video, Math.round(bounds.left * scaleX), Math.round(bounds.top * scaleY),
          canvas.width, canvas.height, 0, 0, canvas.width, canvas.height)
        return canvasData(canvas)
      },
    }
  } catch (error) {
    close()
    throw error
  }
}

export async function writePowerPoint(title: string, pages: { data: string, aspect: number }[]) {
  const { default: PowerPoint } = await import('pptxgenjs')
  const deck = new PowerPoint()
  deck.layout = 'LAYOUT_WIDE'
  deck.title = title
  const width = 13.333333
  const height = 7.5
  for (const page of pages) {
    const slide = deck.addSlide()
    const imageWidth = Math.min(width, height * page.aspect)
    const imageHeight = imageWidth / page.aspect
    slide.addImage({ data: page.data, x: (width - imageWidth) / 2, y: (height - imageHeight) / 2, w: imageWidth, h: imageHeight })
  }
  await deck.writeFile({ fileName: (title.replace(/[<>:"/\\|?*]/g, '_').trim() || 'Presentation') + '.pptx', compression: true })
}

export async function writePdf(title: string, pages: { data: string, aspect: number }[]) {
  const { PDFDocument } = await import('pdf-lib')
  const deck = await PDFDocument.create()
  deck.setTitle(title)
  const width = 720
  const height = 405
  for (const page of pages) {
    const sheet = deck.addPage([width, height])
    const imageWidth = Math.min(width, height * page.aspect)
    const imageHeight = imageWidth / page.aspect
    const image = await deck.embedPng(page.data)
    sheet.drawImage(image, { x: (width - imageWidth) / 2, y: (height - imageHeight) / 2, width: imageWidth, height: imageHeight })
  }
  const bytes = await deck.save()
  const blob = new Blob([new Uint8Array(bytes)], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  try {
    const link = document.createElement('a')
    link.href = url
    link.download = (title.replace(/[<>:"/\\|?*]/g, '_').trim() || 'Presentation') + '.pdf'
    link.click()
  } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
}

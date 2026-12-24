import { expect, test, vi } from 'vitest'
import { embedPngDrawing, embedSvgDrawing, pngDrawing, svgDrawing } from '../src/canvas/drawing-metadata'
import { exportDrawing, importDrawing, stageDrawing } from '../src/canvas/interchange'
import type { CanvasObject } from '../src/canvas/model'

const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const png = new Blob([Uint8Array.from(atob(pixel), char => char.charCodeAt(0))], { type: 'image/png' })
const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="1"/></svg>'
const center = { x: -100, y: 500 }

test('editable images preserve frame geometry and internal links without exporting review data', async () => {
  const frame: CanvasObject = { kind: 'frame', id: 'frame', x: 200, y: -50, w: 400, h: 300 }
  const box: CanvasObject = {
    kind: 'rect', id: 'box', frame: frame.id, x: 24, y: 30, w: 100, h: 40, text: 'Olá 🌍', link: '#other',
  }
  const file = await exportDrawing([
    frame, box,
    { ...box, kind: 'ellipse', id: 'other', x: 210, text: 'Next',
      link: 'https://example.org/reviews/demo?token=secret&tab=history#' + 'f'.repeat(64) },
    { kind: 'artifact', id: 'card', review: 'private-review', x: 0, y: 0, w: 200, h: 120 },
  ], async () => { throw Error('Unexpected asset') }, '#abcdef')
  expect(JSON.stringify(file)).not.toMatch(/private-review|secret|f{64}/)
  expect(file.elements).toContainEqual(expect.objectContaining({ id: 'box', x: 224, y: -20 }))

  const scenes = [await pngDrawing(await embedPngDrawing(png, file)), await svgDrawing(await embedSvgDrawing(svg, file))]
  for (const scene of scenes) {
    const drawing = stageDrawing(scene, center)
    expect(drawing.background).toBe('#abcdef')
    expect(drawing.skipped).toBe(0)
    expect(drawing.objects).toHaveLength(3)
    const parent = drawing.objects.find(item => item.kind === 'frame')
    const next = drawing.objects.find(item => item.kind === 'ellipse')
    expect(parent).toMatchObject({ x: -300, y: 350 })
    expect(parent?.id).not.toBe(frame.id)
    expect(next).toMatchObject({ link: 'https://example.org/reviews/demo?tab=history', frame: parent?.id })
    expect(drawing.objects.find(item => item.kind === 'rect')).toMatchObject({
      x: 24, y: 30, text: box.text, frame: parent?.id, link: '#' + next?.id,
    })
  }
})

test('ordinary images are distinct from damaged editable images', async () => {
  expect(await pngDrawing(png)).toBeUndefined()
  expect(await svgDrawing(svg)).toBeUndefined()
  const scene = { type: 'excalidraw', elements: [] }
  const embedded = await embedPngDrawing(png, scene)
  // Corrupt the metadata checksum immediately before the 12-byte IEND chunk.
  const bytes = new Uint8Array(await embedded.arrayBuffer())
  const view = new DataView(bytes.buffer)
  view.setUint8(bytes.length - 13, view.getUint8(bytes.length - 13) ^ 1)
  await expect(pngDrawing(new Blob([bytes]))).rejects.toThrow(/damaged/)
  const truncated = (await embedSvgDrawing(svg, scene)).replace('<!-- payload-end -->', '')
  await expect(svgDrawing(truncated)).rejects.toThrow(/Invalid SVG drawing/)
})

test('all images are validated before upload and shared assets upload only once', async () => {
  const image = { id: 'one', type: 'image', fileId: 'shared', x: 0, y: 0, width: 40, height: 40 }
  const second = { ...image, id: 'two', x: 60 }
  const asset = { mimeType: 'image/png', dataURL: 'data:image/png;base64,' + pixel }
  const files = { shared: asset, bad: { ...asset, mimeType: 'image/jpeg' } }
  const upload = vi.fn(async () => 'a'.repeat(64))
  await expect(importDrawing({ elements: [image, { ...second, fileId: 'bad' }], files }, center, upload))
    .rejects.toThrow(/invalid image data URL/)
  expect(upload).not.toHaveBeenCalled()
  const result = await importDrawing({ elements: [image, second], files }, center, upload)
  expect(upload).toHaveBeenCalledExactlyOnceWith(asset)
  expect(result.objects.map(object => object.image)).toEqual(['a'.repeat(64), 'a'.repeat(64)])
})

import { expect, test } from '@playwright/test'
import { chartObjects, parseChart } from '../src/canvas/charts'
import { exportDrawing, importDrawing, readLibrary, writeLibrary } from '../src/canvas/interchange'
import { embedPngDrawing, embedSvgDrawing, pngDrawing, svgDrawing } from '../src/canvas/drawing-metadata'

const point = { x: 200, y: 200 }
const upload = () => Promise.reject(Error('Unexpected image upload'))
const asset = () => Promise.reject(Error('Unexpected image read'))

const scene = { type: 'excalidraw', version: 2, elements: [
  { id: 'frame', type: 'frame', x: 20, y: 20, width: 400, height: 200, name: 'Flow' },
  { id: 'node', type: 'rectangle', x: 40, y: 60, width: 100, height: 60, frameId: 'frame', strokeColor: '#223344', backgroundColor: '#f2cbac', fillStyle: 'hachure', roughness: 2 },
  { id: 'label', type: 'text', x: 55, y: 70, text: 'Review', containerId: 'node', fontSize: 20 },
  { id: 'destination', type: 'ellipse', x: 300, y: 60, width: 100, height: 60, frameId: 'frame' },
  { id: 'edge', type: 'arrow', x: 140, y: 90, width: 160, height: 40, points: [[0, 0], [80, 40], [160, 0]], elbowed: true, startBinding: { elementId: 'node' }, endBinding: { elementId: 'destination' }, startArrowhead: 'circle', endArrowhead: 'triangle' },
] }

test('converts labels, frames, styles and multi-point bound paths in both directions', async () => {
  const { objects, skipped } = await importDrawing(scene, point, upload)
  expect(skipped).toBe(0)
  expect(objects).toHaveLength(4)
  const frame = objects.find(item => item.kind === 'frame')!
  const node = objects.find(item => item.kind === 'rect')!
  const ellipse = objects.find(item => item.kind === 'ellipse')!
  const arrow = objects.find(item => item.kind === 'arrow')!
  expect(node).toMatchObject({ x: 20, y: 40, text: 'Review', frame: frame.id, style: { background: '#f2cbac', fill: 'hachure', roughness: 2 } })
  expect(arrow).toMatchObject({ from: node.id, to: ellipse.id, points: [[0, 0], [80, 40], [160, 0]], style: { route: 'elbow', start_head: 'circle', end_head: 'triangle' } })
  const exported = await exportDrawing(objects, asset)
  expect(exported.elements.find(item => item.type === 'text')).toMatchObject({ text: 'Review', containerId: node.id })
  expect(exported.elements.find(item => item.type === 'rectangle')).toMatchObject({ frameId: frame.id, x: frame.x + node.x, y: frame.y + node.y, fillStyle: 'hachure' })
  const again = await importDrawing(exported, point, upload)
  expect(again.objects).toHaveLength(4)
  expect(again.objects.find(item => item.kind === 'rect')).toMatchObject({ text: 'Review', x: 20, y: 40 })
})

test('copies library items with fresh IDs and rejects links that can execute script', async () => {
  const library = readLibrary({ type: 'excalidrawlib', libraryItems: [{ name: 'Flow', elements: scene.elements }] })
  const reloaded = readLibrary(writeLibrary(library))
  expect(reloaded).toHaveLength(1)
  expect(reloaded[0]?.name).toBe('Flow')
  const first = await importDrawing(reloaded[0], point, upload)
  const second = await importDrawing(reloaded[0], point, upload)
  expect(first.objects[0]?.id).not.toEqual(second.objects[0]?.id)
  const unsafe = await importDrawing({ elements: [{ id: 'a', type: 'rectangle', link: 'javascript:alert(1)' }, { id: 'b', type: 'embeddable', link: 'data:text/html,<script>alert(1)</script>' }] }, point, upload)
  expect(unsafe.objects).toHaveLength(1)
  expect(unsafe.objects[0]).not.toHaveProperty('link', expect.any(String))
  expect(unsafe.skipped).toBe(1)
})

test('recovers editable drawing metadata from SVG and PNG', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0 L10 10"/></svg>'
  const drawing = { ...scene, appState: { name: 'Teste — desenho' } }
  expect(await svgDrawing(await embedSvgDrawing(svg, drawing))).toEqual(drawing)
  const png = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' })
  expect(await pngDrawing(png)).toBeUndefined()
  expect(await pngDrawing(await embedPngDrawing(png, drawing))).toEqual(drawing)
})

test('edits bar, line and radar charts created from multiple numeric series', () => {
  const data = parseChart('Quarter\tActual\tTarget\nQ1\t$1,200\t1000\nQ2\t(200)\t75%\nQ3\t400\t900')
  expect(data.series[0]?.values).toEqual([1200, -200, 400])
  expect(data.series[1]?.values).toEqual([1000, .75, 900])
  for (const type of ['bar', 'line', 'radar'] as const) {
    const objects = chartObjects(data, type, point)
    expect(objects.some(item => item.kind === 'text' && item.text === 'Actual')).toBe(true)
    expect(objects.every(item => item.group === objects[0]?.group)).toBe(true)
    expect(objects.every(item => Number.isFinite(item.x) && Number.isFinite(item.y))).toBe(true)
  }
  expect(() => parseChart('Name,Value\nMissing,bad')).toThrow()
})

test('preserves image bytes, background, layer order, and dynamic bindings', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII='
  const digest = 'a'.repeat(64)
  const image = { dataURL: png, mimeType: 'image/png' }
  const input = {
    ...scene, appState: { viewBackgroundColor: '#eeddcc' }, files: { photo: image },
    elements: [...scene.elements, { id: 'photo', type: 'image', x: 0, y: 0, width: 20, height: 20, fileId: 'photo', customData: { scena: { mermaidSource: 'pie\n  "A" : 2' } } }],
  }
  const first = await importDrawing(input, point, async value => { expect(value).toEqual(image); return digest })
  expect(first.background).toBe('#eeddcc')
  const exported = await exportDrawing(first.objects, async id => { expect(id).toBe(digest); return image }, first.background)
  expect(exported.files[digest]).toMatchObject(image)
  const again = await importDrawing(exported, point, async () => digest)
  expect(again.background).toBe(first.background)
  expect(again.objects.map(item => item.kind)).toEqual(first.objects.map(item => item.kind))
  const arrow = again.objects.find(item => item.kind === 'arrow')!
  expect(arrow.from).toBe(again.objects.find(item => item.kind === 'rect')!.id)
  expect(arrow.to).toBe(again.objects.find(item => item.kind === 'ellipse')!.id)
  expect(arrow.from_port).toBeUndefined()
  expect(arrow.to_port).toBeUndefined()
  expect(again.objects.at(-1)).toMatchObject({ kind: 'image', image: digest, text: 'pie\n  "A" : 2' })
})

test('validates the entire scene before uploading an image', async () => {
  let uploads = 0
  await expect(importDrawing({ elements: [
    { id: 'image', type: 'image', fileId: 'file' },
    { id: 'bad', type: 'line', points: [[0, 0], ['invalid', 2]] },
  ], files: { file: { mimeType: 'image/png', dataURL: 'data:image/png;base64,AAAA' } } }, point, async () => { uploads++; return 'a'.repeat(64) })).rejects.toThrow(/invalid path/)
  expect(uploads).toBe(0)
  await expect(importDrawing({ elements: [{ id: 'a', type: 'rectangle' }, { id: 'a', type: 'arrow' }] }, point, upload)).rejects.toThrow(/duplicate/)
})

test('reads legacy public libraries and keeps unnamed items distinct', () => {
  const items = readLibrary({ type: 'excalidrawlib', version: 1, library: [
    [{ id: 'a', type: 'rectangle' }],
    [{ id: 'b', type: 'text', text: 'Service' }],
  ] })
  expect(items.map(item => item.name)).toEqual(['Item 1', 'Service'])
  expect(readLibrary(writeLibrary(items))).toHaveLength(2)
})

test('parses quoted locale-formatted spreadsheet rows and transposed data', () => {
  const tsv = parseChart('\tIncome\tRate\n"Jan, Feb"\t"€1.234,50"\t"12,5%"\n"Mar"\t"(€2.000,25)"\t-20%')
  expect(tsv.labels).toEqual(['Jan, Feb', 'Mar'])
  expect(tsv.series).toEqual([{ name: 'Income', values: [1234.5, -2000.25] }, { name: 'Rate', values: [.125, -.2] }])
  const csv = parseChart('Name,"Q1, 2026","Q2, 2026"\n"Sales; North","$1,250.00",-4\n"Sales; South",5,6', true)
  expect(csv.labels).toEqual(['Q1, 2026', 'Q2, 2026'])
  expect(csv.series).toEqual([{ name: 'Sales; North', values: [1250, -4] }, { name: 'Sales; South', values: [5, 6] }])
  expect(parseChart('Month;Actual\nJan;1,25\nFeb;2,50').series[0]?.values).toEqual([1.25, 2.5])
  expect(() => parseChart('Name,Value\n"Broken,2')).toThrow()
})


test('strips presentation pairing and preview credentials from drawing links', async () => {
  const { portableLink } = await import('../src/canvas/portable-link')
  const secret = 'a'.repeat(64)
  expect(portableLink(`https://scena.example/boards/board?remote=peer&pair=id#key`)).toBe('https://scena.example/boards/board')
  expect(portableLink(`https://scena.example/preview/artifact?Ticket=${secret}`)).toBe('https://scena.example/preview/artifact')
  expect(portableLink(`https://scena.example/reviews/review#${secret}`)).toBe('https://scena.example/reviews/review')
})

test('strips local Home credentials while preserving other root links', async () => {
  const { portableLink } = await import('../src/canvas/portable-link')
  const secret = 'A'.repeat(64)
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    const origin = `http://${host}:9090`
    expect(portableLink(`${origin}/#${secret}`)).toBe(origin + '/')
    expect(portableLink(`${origin}/?key=value#section`)).toBe(origin + '/?key=value#section')
    expect(portableLink(`${origin}/help#${secret}`)).toBe(`${origin}/help#${secret}`)
  }
  expect(portableLink(`https://example.com/#${secret}`)).toBe(`https://example.com/#${secret}`)
})

// @vitest-environment jsdom
/// <reference types="vitest/jsdom" />
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { useCanvasTransfer } from '../src/canvas/canvas-transfer'
import { rememberFile, type DrawingHandle } from '../src/canvas/drawing-files'
import type { CanvasObject } from '../src/canvas/model'
import { installDialogMethods } from './dialog'

// Canvas access is determined when the page loads.
const access = vi.hoisted(() => {
  const access = document.createElement('meta')
  access.name = 'scena-access'
  access.content = 'authenticated'
  document.head.append(access)
  return access
})
afterAll(() => access.remove())
beforeAll(installDialogMethods)

type TransferProps = Parameters<typeof useCanvasTransfer>[0]
const box: CanvasObject = { kind: 'rect', id: 'box', x: 20, y: 30, w: 80, h: 40, layer: 6 }
const rectangle = { type: 'rectangle', id: 'box', x: 0, y: 0, width: 200, height: 100 }
const drawing = { type: 'excalidraw', appState: { viewBackgroundColor: '#eeddcc' }, elements: [rectangle] }
const session = { user: { id: 'lee', name: 'Lee', email: null }, csrf_token: 'session-token' }
const button = (name: string) => screen.getByRole('button', { name })

function Transfer(props: TransferProps) {
  const transfer = useCanvasTransfer(props)
  return <>
    <button type="button" onClick={() => transfer.open('import')}>Import</button>
    <button type="button" onClick={() => transfer.open('export')}>Export</button>
    <button type="button" onClick={() => transfer.open('library')}>Library</button>
    {transfer.panel}
    {transfer.notice && <p role="status">{transfer.notice}</p>}
  </>
}

function openCanvas(options: Partial<TransferProps> = {}) {
  const user = userEvent.setup()
  const insert = vi.fn<TransferProps['insert']>()
  const newBoard = vi.fn<TransferProps['newBoard']>()
  const props = {
    board: 'current', title: 'Proposal', session, organization: 'design', canEdit: true, saving: false,
    objects: new Map([[box.id, box]]), selection: [], themeBackground: '#faf9f6',
    position: () => ({ x: 400, y: 300 }), insert, newBoard, ...options,
  }
  const view = render(<Transfer {...props} />)
  const update = (next: Partial<TransferProps>) => view.rerender(<Transfer {...props} {...next} />)
  return { user, insert, newBoard, update, unmount: view.unmount }
}

beforeEach(() => vi.stubGlobal('localStorage', jsdom.window.localStorage))

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('a rejected drawing keeps its source and imports the corrected copy above existing objects', async () => {
  const { user, insert, newBoard } = openCanvas()
  await user.click(button('Import'))
  const source = screen.getByRole('textbox', { name: 'Drawing JSON' })
  const invalid = JSON.stringify({ ...drawing, elements: [rectangle, rectangle] })
  await user.click(source)
  await user.paste(invalid)
  await user.click(screen.getByRole('checkbox', { name: 'Use drawing background' }))
  await user.click(button('Insert drawing'))
  expect((await screen.findByRole('alert')).textContent).toContain('duplicate element IDs')
  expect(source).toHaveProperty('value', invalid)
  expect(insert).not.toHaveBeenCalled()

  await user.clear(source)
  await user.paste(JSON.stringify({ ...drawing, elements: [rectangle, { type: 'unsupported', id: 'extra' }] }))
  await user.click(button('Insert drawing'))
  expect(await screen.findByText('1 element added · 1 unsupported.')).toBeTruthy()
  expect(insert).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({ id: expect.not.stringMatching(/^box$/), kind: 'rect', x: 300, y: 250, layer: 7 }),
  ], '#eeddcc')
  expect(newBoard).not.toHaveBeenCalled()
})

test('losing edit access during canvas creation stops the import and identifies the canvas to inspect', async () => {
  const { user, insert, newBoard, update } = openCanvas({ saving: true })
  const id = '9b8b7226-9a73-43c3-a7fd-7feb3b20beb7'
  let created = () => {}
  const request = vi.fn<typeof fetch>().mockReturnValueOnce(new Promise(resolve => {
    created = () => resolve(Response.json({ id, version: 1 }))
  }))
  vi.stubGlobal('fetch', request)
  await user.click(button('Import'))
  const source = screen.getByRole('textbox', { name: 'Drawing JSON' })
  await user.click(source)
  await user.paste(JSON.stringify(drawing))
  await user.selectOptions(screen.getByRole('combobox', { name: 'Open in' }), 'new')
  expect(button('Open new canvas')).toHaveProperty('disabled', true)
  update({ saving: false })
  await user.click(button('Open new canvas'))
  await screen.findByText('Working…')
  expect(button('Close')).toHaveProperty('disabled', true)
  update({ saving: false, canEdit: false })
  created()
  expect((await screen.findByRole('alert')).textContent).toContain('Open the new canvas in Artifacts to check the result (' + id + ')')
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/boards', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ title: 'Drawing', organization_id: 'design' }),
    headers: expect.objectContaining({ 'X-Scena-CSRF': session.csrf_token }),
  }))
  expect(source).toHaveProperty('value', JSON.stringify(drawing))
  expect(insert).not.toHaveBeenCalled()
  expect(newBoard).not.toHaveBeenCalled()
})

test('a frame copy includes its shapes and connector without exporting private cards or discussion', async () => {
  const objects: CanvasObject[] = [
    { ...box, id: 'frame', kind: 'frame', w: 500, h: 400 },
    { ...box, id: 'edge', kind: 'connection', from: 'box', to: 'other' },
    { ...box, frame: 'frame' },
    { ...box, id: 'other', x: 200, frame: 'frame' },
    { ...box, id: 'card', kind: 'artifact', review: 'private-review', frame: 'frame' },
    { ...box, id: 'thread', kind: 'thread', anchor: 'box', messages: [{ name: 'Lee', text: 'private-feedback' }] },
    { ...box, id: 'outside', text: 'private-note' },
  ]
  const { user } = openCanvas({ canEdit: false, objects: new Map(objects.map(item => [item.id, item])), selection: ['frame'] })
  await user.click(button('Import'))
  expect(screen.queryByRole('dialog')).toBeNull()
  await user.click(button('Export'))
  expect(screen.getByRole('combobox', { name: 'Area' })).toHaveProperty('value', 'frame')
  expect(screen.getByText(/1 HTML artifact or nested canvas card will be omitted/)).toBeTruthy()
  await user.click(button('Copy Excalidraw'))
  const copied = await navigator.clipboard.readText()
  expect(copied).not.toMatch(/private-|outside/)
  const scene = JSON.parse(copied)
  expect(scene.type).toBe('excalidraw/clipboard')
  expect(scene.elements).toHaveLength(4)
  expect(scene.elements).toContainEqual(expect.objectContaining({
    id: 'edge', startBinding: expect.objectContaining({ elementId: 'box' }), endBinding: expect.objectContaining({ elementId: 'other' }),
  }))
})

test('only the whole drawing can replace the active file and a failed write aborts before retry', async () => {
  const failed = {
    write: vi.fn().mockRejectedValue(new Error('Disk full')), close: vi.fn(), abort: vi.fn().mockResolvedValue(undefined),
  }
  const saved = { write: vi.fn<(data: Blob) => Promise<void>>().mockResolvedValue(undefined), close: vi.fn(), abort: vi.fn() }
  const handle: DrawingHandle = {
    name: 'draft.excalidraw', getFile: vi.fn(), queryPermission: async () => 'granted',
    requestPermission: vi.fn(), createWritable: vi.fn().mockResolvedValueOnce(failed).mockResolvedValueOnce(saved),
  }
  await rememberFile('draft', session.user.id, handle.name, handle)
  const other: CanvasObject = { ...box, id: 'other', kind: 'ellipse', x: 220 }
  const objects = new Map([[box.id, box], [other.id, other]])
  const { user } = openCanvas({ board: 'draft', objects, selection: [box.id] })
  await user.click(button('Export'))
  expect(screen.queryByRole('button', { name: 'Save active file' })).toBeNull()
  await user.selectOptions(screen.getByRole('combobox', { name: 'Area' }), 'all')
  await user.click(button('Save active file'))
  expect((await screen.findByRole('alert')).textContent).toBe('Disk full')
  expect(failed.abort).toHaveBeenCalledTimes(1)
  expect(failed.close).not.toHaveBeenCalled()
  await user.click(button('Save active file'))
  expect(await screen.findByText('Saved draft.excalidraw.')).toBeTruthy()
  expect(handle.createWritable).toHaveBeenCalledTimes(2)
  expect(saved.close).toHaveBeenCalledTimes(1)
  const blob = saved.write.mock.calls[0]?.[0]
  if (!blob) throw Error('No drawing was written')
  const contents = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsText(blob)
  })
  expect(JSON.parse(contents).elements).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: box.id, type: 'rectangle' }),
    expect.objectContaining({ id: other.id, type: 'ellipse' }),
  ]))
})

test.each([
  { name: 'complete', extra: [], id: 'a4c4b6f5-76ee-4163-821a-1f14054e36bc' },
  { name: 'partial', extra: [{ id: 'extra', type: 'unsupported' }], id: 'f162f144-4a11-4f88-ae23-903e86304438' },
])('a $name import only enables saving to the original file if every element survived', async ({ extra, id }) => {
  const { user, newBoard, insert, unmount } = openCanvas()
  const source = JSON.stringify({ ...drawing, elements: [rectangle, ...extra] })
  const file = new File([source], 'original.excalidraw', { type: 'application/json' })
  file.text = async () => source
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ id, version: 1 }))
    .mockImplementationOnce(async (_path, init) => {
      const edit = JSON.parse(String(init?.body))
      return Response.json({
        id, version: 2, title: 'original', role: 'editor', context_key: 'import', presence: [], screenshots: [],
        objects: edit.put, background: edit.background,
      })
    })
  vi.stubGlobal('fetch', request)
  await user.click(button('Import'))
  await user.upload(screen.getByLabelText('Choose drawing file'), file)
  await screen.findByText(file.name)
  await user.selectOptions(screen.getByRole('combobox', { name: 'Open in' }), 'new')
  await user.click(button('Open new canvas'))
  expect(request).toHaveBeenNthCalledWith(2, '/api/boards/' + id, expect.objectContaining({ method: 'POST' }))
  expect(newBoard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    id, objects: [expect.objectContaining({ kind: 'rect' })], background: '#eeddcc',
  }))
  expect(insert).not.toHaveBeenCalled()

  unmount()
  const imported = openCanvas({ board: id })
  await imported.user.click(button('Export'))
  if (extra.length) {
    expect(screen.queryByRole('button', { name: 'Save active file' })).toBeNull()
    expect(screen.queryByText(/Active file:/)).toBeNull()
  } else {
    expect(button('Save active file')).toBeTruthy()
    expect(screen.getByText('Active file: original.excalidraw')).toBeTruthy()
  }
})

test('a failed library reset preserves the saved item for insertion after reopening', async () => {
  const { user, unmount } = openCanvas({ selection: [box.id] })
  await user.click(button('Library'))
  await user.type(screen.getByRole('textbox', { name: 'Item name' }), 'Badge')
  await user.click(button('Add selection'))
  await screen.findByText('Badge')
  await user.click(button('Reset library'))
  vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new DOMException('Quota exceeded', 'QuotaExceededError') })
  await user.click(button('Clear all items'))
  expect((await screen.findByRole('alert')).textContent).toContain('library storage is full')
  expect(screen.getByText('Badge')).toBeTruthy()
  unmount()

  const reopened = openCanvas()
  await reopened.user.click(button('Library'))
  await reopened.user.click(screen.getByRole('button', { name: /^Badge/ }))
  expect(reopened.insert).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ kind: 'rect', layer: 7 })], undefined)
})

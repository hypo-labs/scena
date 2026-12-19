// File handles belong to this editor session. A browser without the File System
// Access API uses the regular file input and download path.
export type DrawingHandle = {
  name: string
  getFile(): Promise<File>
  createWritable(): Promise<{ write(data: Blob): Promise<void>, close(): Promise<void>, abort(): Promise<void> }>
}
type FilePicker = Window & {
  showOpenFilePicker?: (options: object) => Promise<DrawingHandle[]>
  showSaveFilePicker?: (options: object) => Promise<DrawingHandle>
}
const picker = window as FilePicker
const fileType = { description: 'Editable drawing', accept: { 'application/json': ['.excalidraw', '.json'] } }
const activeFiles = new Map<string, { name: string, handle?: DrawingHandle }>()
export const activeFile = (board: string) => activeFiles.get(board)
export function rememberFile(board: string, name: string, handle?: DrawingHandle) { activeFiles.set(board, { name, handle }) }
export const supportsFileOpen = !!picker.showOpenFilePicker
export const supportsFileSave = !!picker.showSaveFilePicker
export const openDrawingHandle = () => picker.showOpenFilePicker!({ multiple: false, types: [fileType, { description: 'Drawing image', accept: { 'image/png': ['.png'], 'image/svg+xml': ['.svg'] } }] })
export const saveDrawingHandle = (name: string) => picker.showSaveFilePicker!({ suggestedName: name, types: [fileType] })
export async function writeDrawingHandle(handle: DrawingHandle, blob: Blob) {
  const writable = await handle.createWritable()
  try { await writable.write(blob); await writable.close() }
  catch (failure) { await writable.abort().catch(() => {}); throw failure }
}

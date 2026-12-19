import { requestId } from '../request-id'
import { shared } from './share'

type FilePermission = 'granted' | 'denied' | 'prompt'
type PermissionOptions = { mode: 'readwrite' }
export type DrawingHandle = {
  name: string
  getFile(): Promise<File>
  queryPermission(options: PermissionOptions): Promise<FilePermission>
  requestPermission(options: PermissionOptions): Promise<FilePermission>
  createWritable(): Promise<{ write(data: Blob): Promise<void>, close(): Promise<void>, abort(): Promise<void> }>
}
type FilePicker = Window & {
  showOpenFilePicker?: (options: object) => Promise<DrawingHandle[]>
  showSaveFilePicker?: (options: object) => Promise<DrawingHandle>
}
export type ActiveDrawingFile = { name: string, handle?: DrawingHandle, permission?: FilePermission }
const picker = window as FilePicker
const fileType = { description: 'Editable drawing', accept: { 'application/json': ['.excalidraw', '.json'] } }
const permissionOptions = { mode: 'readwrite' } as const
const activeFiles = new Map<string, ActiveDrawingFile>()

// Store native handles in IndexedDB because sessionStorage cannot clone them.
// A tab-local session key and account/board pair control which record can be
// recovered across a reload. Shared capability links remain memory-only.
function fileSession() {
  if (shared) return undefined
  try {
    const key = 'scena.drawing-files.session'
    const id = sessionStorage.getItem(key) ?? requestId()
    sessionStorage.setItem(key, id)
    return id
  } catch { return undefined }
}
const session = fileSession()
function fileKey(board: string, user?: string) { return JSON.stringify([session, user ?? 'local', board]) }
const dbName = 'scena.drawing-files'
const storeName = 'active'
async function fileStore<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  if (!session || !window.indexedDB) return
  let db: IDBDatabase | undefined
  try {
    db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(dbName, 1)
      request.onupgradeneeded = () => { request.result.createObjectStore(storeName) }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
      request.onblocked = () => reject(new Error('Drawing handle storage is blocked.'))
    })
    const connection = db
    return await new Promise<T>((resolve, reject) => {
      const transaction = connection.transaction(storeName, mode)
      const request = action(transaction.objectStore(storeName))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
      transaction.onerror = () => reject(transaction.error)
    })
  } catch { return undefined }
  finally { db?.close() }
}
export function activeFile(board: string, user?: string) { return activeFiles.get(fileKey(board, user)) }
export async function restoreFile(board: string, user?: string) {
  const key = fileKey(board, user)
  const remembered = activeFiles.get(key)
  if (remembered) return remembered
  const file = await fileStore('readonly', store => store.get(key)) as ActiveDrawingFile | undefined
  // Check permission on restoration. A prompt is only allowed when the user
  // explicitly selects Save active file, so a reload never asks for access.
  if (file?.handle) {
    try { file.permission = await file.handle.queryPermission(permissionOptions) }
    catch { file.permission = 'denied' }
  }
  if (activeFiles.has(key)) return activeFiles.get(key)
  if (file && typeof file.name === 'string') activeFiles.set(key, file)
  return activeFiles.get(key)
}
export async function rememberFile(board: string, user: string | undefined, name: string, handle?: DrawingHandle) {
  const key = fileKey(board, user)
  const file: ActiveDrawingFile = { name, handle }
  activeFiles.set(key, file)
  if (handle) {
    try { file.permission = await handle.queryPermission(permissionOptions) }
    catch { file.permission = 'denied' }
  }
  const stored = await fileStore('readwrite', store => store.put(file, key))
  // Some browsers cannot clone file handles. Keep the name for download
  // recovery and preserve the original handle for the live session.
  if (stored === undefined) await fileStore('readwrite', store => store.put({ name }, key))
  return file
}
export const supportsFileOpen = !!picker.showOpenFilePicker
export const supportsFileSave = !!picker.showSaveFilePicker
export const openDrawingHandle = () => picker.showOpenFilePicker!({ multiple: false, types: [fileType, { description: 'Drawing image', accept: { 'image/png': ['.png'], 'image/svg+xml': ['.svg'] } }] })
export const saveDrawingHandle = (name: string) => picker.showSaveFilePicker!({ suggestedName: name, types: [fileType] })
export async function authorizeDrawingHandle(handle: DrawingHandle) {
  try {
    if (await handle.queryPermission(permissionOptions) === 'granted') return true
    return await handle.requestPermission(permissionOptions) === 'granted'
  } catch { return false }
}
export async function writeDrawingHandle(handle: DrawingHandle, blob: Blob) {
  const writable = await handle.createWritable()
  try { await writable.write(blob); await writable.close() }
  catch (failure) { await writable.abort().catch(() => {}); throw failure }
}

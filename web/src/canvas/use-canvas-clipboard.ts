import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { requestId } from '../request-id'
import { lineBend, lineVertices, visibleBounds, worldBounds } from './geometry'
import type { CanvasObject, Point } from './model'
import { shared } from './share'
import { containerId, deletionChanges, placeInFrame, removesLastPlacement, remapGroupPaths } from './structure'

const clipboardType = 'application/x-scena-canvas'
const maxTextBytes = 16_384

type Clipboard = {
  board: string
  token: string
  items: CanvasObject[]
  selection: string[]
  lastPosition?: Point
  offset: number
}

function collect(selection: string[], objects: Map<string, CanvasObject>, removed?: string[]) {
  const ids = new Set((removed ?? selection).filter(id => objects.get(id)?.kind !== 'thread'))
  const candidates = [...objects.values()].filter(object => object.kind !== 'thread')
  const included = (id?: string) => id !== undefined && ids.has(id)
  if (!removed) {
    // Include annotations and frame contents, then any edges between copied objects.
    let previous = 0
    while (previous !== ids.size) {
      previous = ids.size
      for (const object of candidates) {
        if (included(containerId(object)) || included(object.from) && included(object.to)) ids.add(object.id)
      }
    }
  }
  return candidates.filter(object => ids.has(object.id)).map(object => {
    const bounds = worldBounds(object, objects)
    const parentCopied = included(containerId(object))
    const anchor = included(object.anchor) ? object.anchor : undefined
    const frame = included(object.frame) ? object.frame : undefined
    const from = included(object.from) ? object.from : undefined
    const to = included(object.to) ? object.to : undefined
    const detached = from !== object.from || to !== object.to
    const points: CanvasObject['points'] = detached
      ? lineVertices(object, bounds, objects).map(point => [point.x - bounds.x, point.y - bounds.y])
      : object.points
    return { ...object, x: parentCopied ? object.x : bounds.x, y: parentCopied ? object.y : bounds.y,
      kind: object.kind === 'connection' && (!from || !to) ? 'arrow' as const : object.kind,
      anchor, frame, from, to, from_port: from ? object.from_port : undefined, to_port: to ? object.to_port : undefined, points, bend: detached ? lineBend(object) || undefined : object.bend, angle: detached ? undefined : object.angle, flip_x: detached ? undefined : object.flip_x,
      flip_y: detached ? undefined : object.flip_y, revision: anchor || from ? object.revision : undefined }
  })
}

function cloneAt(entry: Clipboard, position: Point) {
  const originals = new Map(entry.items.map(object => [object.id, object]))
  const ids = new Map(entry.items.map(object => [object.id, requestId()]))
  const selection = entry.selection.flatMap(id => ids.get(id) ?? [])
  const selected = entry.selection.flatMap(id => originals.get(id) ?? [])
  const bounds = (selected.length ? selected : entry.items).map(object => visibleBounds(object, originals))
  const centerX = (Math.min(...bounds.map(item => item.x)) + Math.max(...bounds.map(item => item.x + item.w))) / 2
  const centerY = (Math.min(...bounds.map(item => item.y)) + Math.max(...bounds.map(item => item.y + item.h))) / 2
  entry.offset = entry.lastPosition?.x === position.x && entry.lastPosition.y === position.y ? entry.offset + 24 : 0
  entry.lastPosition = position
  const dx = position.x - centerX + entry.offset
  const dy = position.y - centerY + entry.offset
  const remapGroups = remapGroupPaths(entry.items)
  const remap = (id?: string) => id ? ids.get(id) : undefined
  const items = entry.items.map(object => {
    const root = !containerId(object)
    return { ...object, id: ids.get(object.id)!, cover: undefined, created_at: object.kind === 'note' ? Date.now() : undefined,
      x: root ? object.x + dx : object.x, y: root ? object.y + dy : object.y,
      anchor: remap(object.anchor), frame: remap(object.frame), from: remap(object.from), to: remap(object.to),
      ...remapGroups(object), link: object.link?.startsWith('#') && ids.has(object.link.slice(1)) ? '#' + ids.get(object.link.slice(1)) : object.link }
  })
  return { items, selection: selection.length ? selection : items.map(object => object.id) }
}

function outsideEditor(event: ClipboardEvent) {
  const target = event.target instanceof Element ? event.target : document.activeElement
  return event.defaultPrevented || !!document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
    !!target?.closest('input, textarea, select, iframe, dialog, [role="dialog"]') ||
    target instanceof HTMLElement && target.isContentEditable || document.activeElement instanceof HTMLIFrameElement
}

function fitText(text: string) {
  const bytes = new TextEncoder().encode(text.slice(0, maxTextBytes))
  if (bytes.length <= maxTextBytes) return new TextDecoder().decode(bytes)
  let end = maxTextBytes
  while ((bytes[end]! & 0xc0) === 0x80) end--
  return new TextDecoder().decode(bytes.subarray(0, end))
}

export function useCanvasClipboard({ board, objects, selection, canCopy, canEdit, position, update, setSelection, pasteDrawing }: {
  board: string
  objects: Map<string, CanvasObject>
  selection: string[]
  canCopy: boolean
  canEdit: boolean
  position: () => Point
  update: (put: CanvasObject[], remove?: string[]) => void
  setSelection: (ids: string[]) => void
  pasteDrawing?: (text: string) => boolean
}) {
  const saved = useRef<Clipboard>(undefined)
  const [notice, setNotice] = useState('')
  const copy = useEffectEvent((event: ClipboardEvent) => {
    if (outsideEditor(event) || document.getSelection()?.isCollapsed === false) {
      saved.current = undefined
      return
    }
    const cutting = event.type === 'cut'
    if (!canCopy || cutting && !canEdit || !selection.length) return
    let changes = cutting ? deletionChanges(selection, objects) : undefined
    setNotice('')
    if (shared && changes && removesLastPlacement(changes.remove, objects)) {
      changes = undefined
      setNotice('Copied the selection. Keep at least one card for each artifact and linked canvas.')
    }
    const items = collect(selection, objects, changes?.remove)
    if (!items.length) return
    const token = requestId()
    saved.current = { board, token, items: structuredClone(items), selection: [...selection], offset: 0 }
    // The browser clipboard holds a random marker. Board content stays in this editor.
    try { event.clipboardData?.setData(clipboardType, token) } catch { /* Keep the in-memory copy. */ }
    event.preventDefault()
    if (changes?.remove.length) {
      update(changes.put, changes.remove)
      setSelection([])
    }
  })

  const paste = useEffectEvent((event: ClipboardEvent) => {
    if (!canCopy || !canEdit || outsideEditor(event) || event.clipboardData?.files.length) return
    const data = event.clipboardData
    const entry = saved.current
    const marker = data?.getData(clipboardType)
    // If the browser withholds clipboard data, the current editor can still paste its own copy.
    if (entry?.board === board && (entry.token === marker || !data?.types.length)) {
      event.preventDefault()
      const next = cloneAt(entry, position())
      update(next.items)
      setSelection(next.selection)
      setNotice('')
      return
    }
    const text = data?.getData('application/vnd.excalidraw+json') || data?.getData('text/plain') || data?.getData('text/uri-list')
    if (!text?.trim()) return
    event.preventDefault()
    if (pasteDrawing?.(text)) return
    const point = position()
    const content = fitText(text)
    const lines = content.split(/\r?\n/)
    const w = Math.max(228, Math.min(480, Math.max(...lines.map(line => line.length)) * 10 + 32))
    const h = Math.max(86, lines.reduce((height, line) => height + Math.max(1, Math.ceil(line.length / ((w - 32) / 10))) * 26, 26))
    const item = placeInFrame({ id: requestId(), kind: 'text', text: content,
      x: point.x - w / 2, y: point.y - h / 2, w, h }, objects, point)
    update([item])
    setSelection([item.id])
    setNotice('')
  })

  useEffect(() => {
    const write = (event: ClipboardEvent) => copy(event)
    const read = (event: ClipboardEvent) => paste(event)
    window.addEventListener('copy', write)
    window.addEventListener('cut', write)
    window.addEventListener('paste', read)
    return () => {
      window.removeEventListener('copy', write)
      window.removeEventListener('cut', write)
      window.removeEventListener('paste', read)
    }
  }, [])
  return notice
}

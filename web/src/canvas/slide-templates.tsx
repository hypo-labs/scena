import { useState } from 'react'
import { X } from 'lucide-react'
import { buttonClass } from '../ui/review-controls'
import { requestId } from '../request-id'
import type { Board, CanvasObject } from './model'
import { validObject } from './model'
import { slideContents, slideTitle } from './slide-model'
import { duplicateSelection } from './structure'

type Layout = { id: string, title: string, tag: string, frame: CanvasObject, objects: CanvasObject[] }

function preset(id: string, title: string, tag: string, contents: Omit<CanvasObject, 'id' | 'frame'>[]): Layout {
  return {
    id, title, tag, frame: { id, kind: 'frame', text: title, x: 0, y: 0, w: 960, h: 540 },
    objects: contents.map((object, index) => ({ ...object, id: id + '-' + index, frame: id })),
  }
}

const builtIn = [
  preset('blank', 'Blank', 'General', []),
  preset('title', 'Title and subtitle', 'Introduction', [
    { kind: 'text', x: 68, y: 152, w: 824, h: 104, text: 'Presentation title', font_size: 56 },
    { kind: 'text', x: 70, y: 272, w: 760, h: 80, text: 'Subtitle or opening message', font_size: 26 },
  ]),
  preset('comparison', 'Two-column comparison', 'Comparison', [
    { kind: 'text', x: 42, y: 24, w: 880, h: 80, text: 'Compare two approaches', font_size: 36 },
    { kind: 'rect', x: 52, y: 126, w: 410, h: 354, filled: true, color: '#ae421e', text: 'First approach', font_size: 26 },
    { kind: 'rect', x: 498, y: 126, w: 410, h: 354, filled: true, color: '#705e52', text: 'Second approach', font_size: 26 },
  ]),
  preset('process', 'Three steps', 'Process', [
    { kind: 'text', x: 42, y: 36, w: 880, h: 80, text: 'Process overview', font_size: 36 },
    { kind: 'rect', x: 52, y: 202, w: 238, h: 136, text: 'First step', font_size: 23 },
    { kind: 'arrow', x: 300, y: 270, w: 48, h: 0, points: [[0, 0], [48, 0]] },
    { kind: 'rect', x: 360, y: 202, w: 238, h: 136, text: 'Second step', font_size: 23 },
    { kind: 'arrow', x: 608, y: 270, w: 48, h: 0, points: [[0, 0], [48, 0]] },
    { kind: 'rect', x: 668, y: 202, w: 238, h: 136, text: 'Third step', font_size: 23 },
  ]),
]

function isNative(object: CanvasObject) {
  return !['artifact', 'canvas', 'image', 'thread', 'frame'].includes(object.kind)
}

function readLayouts(key: string): Layout[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(data)) return []
    return data.filter((item): item is Layout => item && typeof item.id === 'string' &&
      typeof item.title === 'string' && typeof item.tag === 'string' && validObject(item.frame) && item.frame.kind === 'frame' &&
      Array.isArray(item.objects) && item.objects.every((object: unknown) => validObject(object) && isNative(object))).slice(0, 30)
  } catch { return [] }
}

function readRecent(key: string): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(data) ? data.filter((item): item is string => typeof item === 'string').slice(0, 8) : []
  } catch { return [] }
}

function saveStorage(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Retain this session's layouts. */ }
}

// Save only native objects locally. Removing unsupported dependencies avoids
// embedding a private artifact, image, or nested board reference in a template
// which could be reused on another board.
function personalLayout(frame: CanvasObject, board: Board): Layout {
  let objects = slideContents(frame, board.objects).filter(isNative)
  while (true) {
    const ids = new Set([frame.id, ...objects.map(item => item.id)])
    const kept = objects.filter(item => [item.anchor, item.from, item.to, item.frame].every(id => !id || ids.has(id)))
    if (kept.length === objects.length) break
    objects = kept
  }
  return { id: requestId(), title: slideTitle(frame), tag: 'Personal', frame, objects }
}

export function SlideTemplates({ board, frame, user, insert, close }: {
  board: Board, frame?: CanvasObject, user: string, insert: (layout: Layout, sharedTemplate?: boolean) => boolean, close: () => void,
}) {
  const key = 'scena/slide-layouts/' + user
  const recentKey = 'scena/slide-layout-recent/' + user
  const [personal, setPersonal] = useState(() => readLayouts(key))
  const [recent, setRecent] = useState(() => readRecent(recentKey))
  const [filter, setFilter] = useState('')
  const [scope, setScope] = useState('All')
  const shared = board.objects.filter(item => item.kind === 'frame' && item.slide_template)
    .map(item => ({ id: item.id, title: slideTitle(item), tag: 'Shared', frame: item, objects: slideContents(item, board.objects) }))
  const available = [...builtIn, ...personal, ...shared]
  const matching = available.filter(item => (scope === 'All' || scope === item.tag || scope === 'Recent' && recent.includes(item.id)) &&
    (item.title + ' ' + item.tag).toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => (recent.indexOf(a.id) < 0 ? Infinity : recent.indexOf(a.id)) - (recent.indexOf(b.id) < 0 ? Infinity : recent.indexOf(b.id)))
  function insertLayout(layout: Layout) {
    if (!insert(layout)) return
    const next = [layout.id, ...recent.filter(id => id !== layout.id)].slice(0, 8)
    setRecent(next)
    saveStorage(recentKey, next)
    close()
  }
  return <aside className="frame-notes frame-templates" aria-label="Slide templates">
    <div className="frame-organizer-header"><strong>Slide layouts</strong><button className={buttonClass} onClick={close} aria-label="Close layouts"><X /></button></div>
    <input aria-label="Search layouts" value={filter} placeholder="Find a layout" onChange={event => setFilter(event.target.value)} />
    <select aria-label="Layout category" value={scope} onChange={event => setScope(event.target.value)}>
      {['All', 'Recent', 'General', 'Introduction', 'Comparison', 'Process', 'Personal', 'Shared'].map(tag => <option key={tag}>{tag}</option>)}
    </select>
    <div className="frame-template-list">
      {matching.map(layout => <div key={layout.id} className="frame-template-row">
        <button className={buttonClass} onClick={() => insertLayout(layout)}>
          <strong>{layout.title}</strong><span>{layout.tag}{recent.includes(layout.id) ? ' · Recent' : ''}</span>
        </button>
        {layout.tag === 'Personal' && <button className={buttonClass} aria-label={'Remove ' + layout.title + ' layout'} onClick={() => {
          const next = personal.filter(item => item.id !== layout.id)
          setPersonal(next)
          saveStorage(key, next)
        }}><X /></button>}
      </div>)}
      {!matching.length && <p>No matching layouts.</p>}
    </div>
    {frame && <>
      <button className={buttonClass} onClick={() => {
        const next = [personalLayout(frame, board), ...personal].slice(0, 30)
        setPersonal(next)
        saveStorage(key, next)
        setFilter('')
        setScope('Personal')
      }}>Save personal layout</button>
      <button className={buttonClass} onClick={() => {
        const layout = { id: frame.id, title: slideTitle(frame), tag: 'Shared', frame, objects: slideContents(frame, board.objects) }
        if (insert(layout, true)) { setFilter(''); setScope('Shared') }
      }}>Save shared layout</button>
      <p>Personal layouts keep native elements. Shared layouts live on this canvas.</p>
    </>}
  </aside>
}

export function cloneLayout(layout: Layout) {
  const objects = new Map([layout.frame, ...layout.objects].map(item => [item.id, item]))
  const copy = duplicateSelection([layout.frame.id], objects)
  return { items: copy.objects, frame: copy.objects.find(item => item.kind === 'frame')! }
}

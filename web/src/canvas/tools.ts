import {
  Circle, Diamond, Eraser, Frame, Hand, MessageCircle, Minus, MousePointer2, MoveUpRight, Pencil,
  Square, StickyNote, Type, Workflow, Copy, FilePlus2, ImagePlus, Redo2, Trash2, Undo2, Group, Ungroup,
  Maximize, Plus, Scan, MessagesSquare, MessageSquarePlus, Lock, Pointer, Search, PaintBucket, Layers, FileUp, Download, Library, ChartNoAxesColumn, Globe, Link, ExternalLink, Link2, WandSparkles, ArrowLeft, ArrowRight, ArrowUp, ArrowDown, FileCode2, Bot, ClipboardCopy, ClipboardPaste, BoxSelect, Unlink, FlipHorizontal2, FlipVertical2, LockOpen, AlignHorizontalJustifyStart, AlignHorizontalJustifyEnd, AlignVerticalJustifyStart, AlignVerticalJustifyEnd, MoveHorizontal, MoveVertical, ArrowUpToLine, ArrowDownToLine, Crop,
  Lasso, Map, Grid2X2, Magnet, Settings2, ScanEye, Eye, EyeOff, Keyboard, List,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

export type Permission = 'view' | 'comment' | 'edit'
export type ToolFamily = 'draw' | 'shapes' | 'connectors' | 'text'
type CommandDefinition = {
  label: string, icon: LucideIcon, permission: Permission, shortcuts?: readonly string[], family?: ToolFamily
}

export const tools = {
  select: { label: 'Select', icon: MousePointer2, shortcuts: ['V', '1'], permission: 'view' },
  lasso: { label: 'Lasso selection', icon: Lasso, shortcuts: ['Q'], permission: 'view' },
  hand: { label: 'Pan', icon: Hand, shortcuts: ['H'], permission: 'view' },
  draw: { label: 'Freehand', icon: Pencil, shortcuts: ['P', 'X', '7'], permission: 'edit', family: 'draw' },
  'auto-shape': { label: 'Draw to shape', icon: WandSparkles, shortcuts: ['Shift+X'], permission: 'edit', family: 'draw' },
  bucket: { label: 'Bucket fill', icon: PaintBucket, shortcuts: ['B'], permission: 'edit', family: 'draw' },
  laser: { label: 'Laser pointer', icon: Pointer, shortcuts: ['K'], permission: 'view', family: 'draw' },
  eraser: { label: 'Eraser', icon: Eraser, shortcuts: ['E'], permission: 'edit', family: 'draw' },
  rect: { label: 'Rectangle', icon: Square, shortcuts: ['R', '2'], permission: 'edit', family: 'shapes' },
  ellipse: { label: 'Ellipse', icon: Circle, shortcuts: ['O', '4'], permission: 'edit', family: 'shapes' },
  diamond: { label: 'Diamond', icon: Diamond, shortcuts: ['D', '3'], permission: 'edit', family: 'shapes' },
  frame: { label: 'Frame', icon: Frame, shortcuts: ['F'], permission: 'edit', family: 'shapes' },
  line: { label: 'Line', icon: Minus, shortcuts: ['L', '6'], permission: 'edit', family: 'connectors' },
  arrow: { label: 'Arrow', icon: MoveUpRight, shortcuts: ['A', '5'], permission: 'edit', family: 'connectors' },
  connection: { label: 'Connect objects', icon: Workflow, shortcuts: ['C'], permission: 'edit', family: 'connectors' },
  text: { label: 'Text', icon: Type, shortcuts: ['T', '8'], permission: 'edit', family: 'text' },
  note: { label: 'Sticky note', icon: StickyNote, shortcuts: ['N'], permission: 'edit', family: 'text' },
  thread: { label: 'Comment', icon: MessageCircle, shortcuts: ['M'], permission: 'comment' },
} as const satisfies Record<string, CommandDefinition>
export type Tool = keyof typeof tools

export const commands = {
  ...tools,
  importDrawing: { label: 'Import drawing', icon: FileUp, shortcuts: ['Mod+O'], permission: 'edit' },
  exportDrawing: { label: 'Export drawing', icon: Download, shortcuts: ['Mod+S', 'Mod+Shift+E'], permission: 'view' },
  library: { label: 'Drawing library', icon: Library, permission: 'edit' },
  mermaid: { label: 'Mermaid diagram', icon: Workflow, permission: 'edit' },
  chart: { label: 'Data chart', icon: ChartNoAxesColumn, permission: 'edit' },
  cropImage: { label: 'Crop image', icon: Crop, permission: 'edit' },
  embed: { label: 'Web embed', icon: Globe, permission: 'edit' },
  followLink: { label: 'Open object link', icon: ExternalLink, permission: 'view' },
  copyObjectLink: { label: 'Copy link to object', icon: Link2, permission: 'view' },
  objectLink: { label: 'Edit object link', icon: Link, shortcuts: ['Mod+K'], permission: 'edit' },
  copyHtml: { label: 'Copy HTML source', icon: FileCode2, permission: 'view' },
  copyStyle: { label: 'Copy style', icon: ClipboardCopy, shortcuts: ['Mod+Alt+C'], permission: 'view' },
  pastePlain: { label: 'Paste as plain text', icon: ClipboardPaste, shortcuts: ['Mod+Shift+V'], permission: 'edit' },
  pasteStyle: { label: 'Paste style', icon: ClipboardPaste, shortcuts: ['Mod+Alt+V'], permission: 'edit' },
  flowLeft: { label: 'Create node left', icon: ArrowLeft, shortcuts: ['Mod+ArrowLeft'], permission: 'edit' },
  flowRight: { label: 'Create node right', icon: ArrowRight, shortcuts: ['Mod+ArrowRight'], permission: 'edit' },
  flowUp: { label: 'Create node above', icon: ArrowUp, shortcuts: ['Mod+ArrowUp'], permission: 'edit' },
  flowDown: { label: 'Create node below', icon: ArrowDown, shortcuts: ['Mod+ArrowDown'], permission: 'edit' },
  toggleLock: { label: 'Lock or unlock selection', icon: LockOpen, shortcuts: ['Mod+Shift+L'], permission: 'edit' },
  unlockAll: { label: 'Unlock all objects', icon: LockOpen, permission: 'edit' },
  lockAll: { label: 'Lock all objects', icon: Lock, permission: 'edit' },
  flipHorizontal: { label: 'Flip horizontal', icon: FlipHorizontal2, shortcuts: ['Shift+H'], permission: 'edit' },
  flipVertical: { label: 'Flip vertical', icon: FlipVertical2, shortcuts: ['Shift+V'], permission: 'edit' },
  sendBackward: { label: 'Send backward', icon: ArrowDown, shortcuts: ['Mod+['], permission: 'edit' },
  bringForward: { label: 'Bring forward', icon: ArrowUp, shortcuts: ['Mod+]'], permission: 'edit' },
  sendBack: { label: 'Send to back', icon: ArrowDownToLine, shortcuts: ['Mod+Shift+[', 'Mod+Shift+BracketLeft'], permission: 'edit' },
  bringFront: { label: 'Bring to front', icon: ArrowUpToLine, shortcuts: ['Mod+Shift+]', 'Mod+Shift+BracketRight'], permission: 'edit' },
  alignLeft: { label: 'Align left', icon: AlignHorizontalJustifyStart, shortcuts: ['Mod+Shift+ArrowLeft'], permission: 'edit' },
  alignRight: { label: 'Align right', icon: AlignHorizontalJustifyEnd, shortcuts: ['Mod+Shift+ArrowRight'], permission: 'edit' },
  alignTop: { label: 'Align top', icon: AlignVerticalJustifyStart, shortcuts: ['Mod+Shift+ArrowUp'], permission: 'edit' },
  alignBottom: { label: 'Align bottom', icon: AlignVerticalJustifyEnd, shortcuts: ['Mod+Shift+ArrowDown'], permission: 'edit' },
  distributeHorizontal: { label: 'Distribute horizontally', icon: MoveHorizontal, shortcuts: ['Alt+H'], permission: 'edit' },
  distributeVertical: { label: 'Distribute vertically', icon: MoveVertical, shortcuts: ['Alt+V'], permission: 'edit' },
  closePath: { label: 'Close polygon', icon: Square, permission: 'edit' },
  openPath: { label: 'Open polygon', icon: Unlink, permission: 'edit' },
  bindText: { label: 'Bind text to shape', icon: Link, permission: 'edit' },
  unbindText: { label: 'Unbind text from shape', icon: Unlink, permission: 'edit' },
  wrapText: { label: 'Wrap or unwrap text', icon: Square, shortcuts: ['W'], permission: 'edit' },
  autoResizeText: { label: 'Toggle automatic text sizing', icon: Type, shortcuts: ['Alt+W'], permission: 'edit' },
  addSlide: { label: 'Add slide', icon: Frame, shortcuts: ['Alt+A'], permission: 'edit' },
  selectFrameContents: { label: 'Select frame contents', icon: BoxSelect, permission: 'view' },
  releaseFrameContents: { label: 'Remove contents from frame', icon: Unlink, permission: 'edit' },
  generateDiagram: { label: 'Generate diagram with agent', icon: Bot, permission: 'comment' },
  wireframeToCode: { label: 'Turn wireframe into HTML', icon: FileCode2, permission: 'comment' },
  artifact: { label: 'Add artifact', icon: FilePlus2, permission: 'edit' },
  image: { label: 'Add image', icon: ImagePlus, shortcuts: ['I', '9'], permission: 'edit' },
  undo: { label: 'Undo', icon: Undo2, shortcuts: ['Mod+Z'], permission: 'edit' },
  redo: { label: 'Redo', icon: Redo2, shortcuts: ['Mod+Shift+Z', 'Mod+Y'], permission: 'edit' },
  duplicate: { label: 'Duplicate selection', icon: Copy, shortcuts: ['Mod+D'], permission: 'edit' },
  clearDrawing: { label: 'Clear drawing', icon: Trash2, permission: 'edit' },
  delete: { label: 'Delete selection', icon: Trash2, shortcuts: ['Delete', 'Backspace'], permission: 'edit' },
  group: { label: 'Group', icon: Group, shortcuts: ['Mod+G'], permission: 'edit' },
  ungroup: { label: 'Ungroup', icon: Ungroup, shortcuts: ['Mod+Shift+G'], permission: 'edit' },
  wrap: { label: 'Frame selection', icon: Frame, shortcuts: ['Mod+Alt+F'], permission: 'edit' },
  rename: { label: 'Rename frame', icon: Pencil, permission: 'edit' },
  selectAll: { label: 'Select all', icon: Scan, shortcuts: ['Mod+A'], permission: 'view' },
  zoomSelection: { label: 'Zoom to selection', icon: Scan, shortcuts: ['Shift+Digit2'], permission: 'view' },
  fit: { label: 'Fit canvas', icon: Maximize, shortcuts: ['0', 'Shift+Digit1'], permission: 'view' },
  zoomIn: { label: 'Zoom in', icon: Plus, shortcuts: ['+', '='], permission: 'view' },
  zoomOut: { label: 'Zoom out', icon: Minus, shortcuts: ['-'], permission: 'view' },
  threads: { label: 'Threads', icon: MessagesSquare, permission: 'view' },
  commentSelection: { label: 'Comment on selection', icon: MessageSquarePlus, permission: 'comment' },
  commentArea: { label: 'Comment area', icon: MessageSquarePlus, permission: 'comment' },
  lockTool: { label: 'Keep tool selected', icon: Lock, permission: 'edit' },
  finger: { label: 'Pan with finger', icon: Pointer, permission: 'edit' },
  styleNext: { label: 'Next drawing style', icon: PaintBucket, permission: 'edit' },
  style: { label: 'Style', icon: PaintBucket, permission: 'edit' },
  arrange: { label: 'Arrange', icon: Layers, permission: 'edit' },
  palette: { label: 'Command palette', icon: Search, shortcuts: ['Mod+/', 'Mod+Shift+P'], permission: 'view' },
  shortcuts: { label: 'Keyboard shortcuts', icon: Keyboard, shortcuts: ['?', 'Shift+Slash', 'Shift+/'], permission: 'view' },
  search: { label: 'Search canvas', icon: Search, shortcuts: ['Mod+F'], permission: 'view' },
  objects: { label: 'Canvas objects', icon: List, permission: 'view' },
  minimap: { label: 'Minimap', icon: Map, shortcuts: ['Alt+M'], permission: 'view' },
  grid: { label: 'Show grid', icon: Grid2X2, shortcuts: ["Mod+'"], permission: 'view' },
  snap: { label: 'Snap to grid', icon: Magnet, shortcuts: ['Alt+S'], permission: 'view' },
  preferences: { label: 'Canvas preferences', icon: Settings2, permission: 'view' },
  viewMode: { label: 'View mode', icon: Eye, shortcuts: ['Alt+R'], permission: 'view' },
  zen: { label: 'Zen mode', icon: EyeOff, shortcuts: ['Alt+Z'], permission: 'view' },
  resetZoom: { label: 'Zoom to 100%', icon: ScanEye, shortcuts: ['Mod+0', 'Shift+Digit3'], permission: 'view' },
  zoom25: { label: 'Zoom to 25%', icon: ScanEye, permission: 'view' },
  zoom50: { label: 'Zoom to 50%', icon: ScanEye, permission: 'view' },
  zoom200: { label: 'Zoom to 200%', icon: ScanEye, permission: 'view' },
  zoom400: { label: 'Zoom to 400%', icon: ScanEye, permission: 'view' },
  zoom3000: { label: 'Zoom to 3000%', icon: ScanEye, permission: 'view' },
} as const satisfies Record<string, CommandDefinition>
export type Command = keyof typeof commands
export const commandIds = Object.keys(commands) as Command[]
export const zoomCommands: Command[] = ['zoom25', 'zoom50', 'resetZoom', 'zoom200', 'zoom400', 'zoom3000', 'fit', 'zoomSelection']
export const viewCommands: Command[] = ['lasso', 'search', 'objects', 'minimap', 'grid', 'snap', 'preferences', 'viewMode', 'zen', 'shortcuts', 'palette']

export const families: Record<ToolFamily, { label: string, tools: Tool[] }> = {
  draw: { label: 'Draw', tools: ['draw', 'eraser', 'auto-shape', 'bucket', 'laser'] },
  shapes: { label: 'Shapes', tools: ['rect', 'ellipse', 'diamond', 'frame'] },
  connectors: { label: 'Connectors', tools: ['arrow', 'line', 'connection'] },
  text: { label: 'Text', tools: ['text', 'note'] },
}
export function permitted(id: Command, canEdit: boolean, canComment: boolean) {
  const permission = commands[id].permission
  return permission === 'view' || (permission === 'comment' ? canComment : canEdit)
}
export function isTool(id: Command): id is Tool { return Object.hasOwn(tools, id) }

export function shortcutLabel(id: Command) {
  const { shortcuts } = commands[id] as CommandDefinition
  return shortcuts?.[0]?.replace('Mod', /Mac|iPhone|iPad/.test(navigator.platform) ? 'Cmd' : 'Ctrl').replace('Digit', '')
}
export function commandForKey(event: KeyboardEvent, keymap: 'scena' | 'excalidraw' = 'scena') {
  const mod = event.ctrlKey || event.metaKey
  if (keymap === 'excalidraw' && event.key === '0' && !mod && !event.altKey && !event.shiftKey) return 'eraser'
  const prefix = (mod ? 'Mod+' : '') + (event.altKey ? 'Alt+' : '')
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key
  const chord = prefix + (event.shiftKey && key !== '+' && key !== '?' ? 'Shift+' : '') + key
  const code = prefix + (event.shiftKey ? 'Shift+' : '') + event.code
  const exact = commandIds.find(id => {
    const shortcuts = (commands[id] as CommandDefinition).shortcuts
    return shortcuts?.includes(chord) || shortcuts?.includes(code)
  })
  return exact ?? (!mod && !event.altKey
    ? commandIds.find(id => isTool(id) && (commands[id] as CommandDefinition).shortcuts?.includes(key))
    : undefined)
}

export type CommandControls = {
  enabled: (id: Command) => boolean
  run: (id: Command, opener?: HTMLElement) => void
  pressed: (id: Command) => boolean | undefined
}

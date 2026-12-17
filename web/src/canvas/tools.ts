import {
  Circle, Diamond, Eraser, Frame, Hand, MessageCircle, Minus, MousePointer2, MoveUpRight, Pencil,
  Square, StickyNote, Type, Workflow,
} from 'lucide-react'

export const tools = [
  { id: 'select', label: 'Select', icon: MousePointer2, key: 'V' },
  { id: 'hand', label: 'Pan', icon: Hand, key: 'H' },
  { id: 'note', label: 'Sticky note', icon: StickyNote, key: 'N' },
  { id: 'text', label: 'Text', icon: Type, key: 'T' },
  { id: 'draw', label: 'Freehand', icon: Pencil, key: 'P' },
  { id: 'eraser', label: 'Eraser', icon: Eraser, key: 'E' },
  { id: 'rect', label: 'Rectangle', icon: Square, key: 'R' },
  { id: 'ellipse', label: 'Ellipse', icon: Circle, key: 'O' },
  { id: 'diamond', label: 'Diamond', icon: Diamond, key: 'D' },
  { id: 'line', label: 'Line', icon: Minus, key: 'L' },
  { id: 'arrow', label: 'Arrow', icon: MoveUpRight, key: 'A' },
  { id: 'connection', label: 'Connect objects', icon: Workflow, key: 'C' },
  { id: 'frame', label: 'Frame', icon: Frame, key: 'F' },
  { id: 'thread', label: 'Comment', icon: MessageCircle, key: 'M' },
] as const
export type Tool = typeof tools[number]['id']

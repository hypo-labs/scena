import type { DragEvent } from 'react'
import type { Tool } from './tools'
export const toolDrag = 'application/x-scena-tool'
export const draggableTools = ['rect', 'ellipse', 'diamond', 'frame', 'note', 'text'] as const
export type DraggableTool = typeof draggableTools[number]
export function draggableTool(value: string): value is DraggableTool { return draggableTools.some(tool => tool === value) }

export function beginToolDrag(event: DragEvent, tool: Tool) {
  if (!draggableTool(tool)) return
  event.dataTransfer.setData(toolDrag, tool)
  event.dataTransfer.effectAllowed = 'copy'
  const preview = document.createElement('canvas')
  preview.width = 144; preview.height = 104
  const context = preview.getContext('2d')
  if (!context) return
  context.globalAlpha = .75; context.strokeStyle = '#ae421e'; context.lineWidth = 2
  context.fillStyle = tool === 'note' ? '#ffe69e' : '#faf9f6'
  context.beginPath()
  if (tool === 'ellipse') context.ellipse(72, 52, 64, 44, 0, 0, Math.PI * 2)
  else if (tool === 'diamond') { context.moveTo(72, 8); context.lineTo(136, 52); context.lineTo(72, 96); context.lineTo(8, 52); context.closePath() }
  else context.roundRect(8, 8, 128, 88, 5)
  context.fill(); context.stroke()
  if (tool === 'text') { context.font = '18px Arial'; context.fillStyle = '#593628'; context.textAlign = 'center'; context.fillText('Text', 72, 58) }
  event.dataTransfer.setDragImage(preview, 72, 52)
}

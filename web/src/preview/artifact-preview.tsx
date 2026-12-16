import { useLayoutEffect, useRef } from 'react'
import type { PreviewBridge } from './use-preview-bridge'
import type { Box } from './preview-protocol'
import type { NumberedThread } from '../threads/thread-panel'
import type { Thread } from '../review/use-review'
import { threadTitle } from '../threads/comment-composer'
import { Icon, ReviewButton } from '../ui/review-controls'

export type PreviewSpace = { width: number, height: number, covers: Box[] }
const pinSize = 44
const selectionWidth = 116

function overlaps(a: Box, b: Box) {
  return a[0] < b[0] + b[2] && a[0] + a[2] > b[0] &&
    a[1] < b[1] + b[3] && a[1] + a[3] > b[1]
}

function placePins(bridge: PreviewBridge, threads: NumberedThread[], space: PreviewSpace, size: number) {
  const placed: { item: NumberedThread, box: Box }[] = []
  if (space.width < size || space.height < size) return placed
  for (const item of threads) {
    if (item.thread.lifecycle !== 'open') continue
    const rect = bridge.geometry.get(item.thread.thread)?.box
    if (!rect) continue
    const [left, top, width, height] = rect
    const pin: Box = [Math.max(0, Math.min(left + (width - size) / 2, space.width - size)),
      Math.max(0, Math.min(top + (height - size) / 2, space.height - size)), size, size]
    if (space.covers.some(cover => overlaps(pin, cover)) || placed.some(other => overlaps(pin, other.box))) continue
    placed.push({ item, box: pin })
  }
  return placed
}

function placeSelection(boxes: Box[], space: PreviewSpace) {
  if (space.width < selectionWidth + 8) return
  for (const box of [boxes.at(-1), boxes[0]]) {
    if (!box) continue
    const [left, top, width, height] = box
    const x = Math.max(4, Math.min(left, space.width - selectionWidth - 4))
    const candidates: Box[] = [
      [x, top + height + 5, selectionWidth, pinSize],
      [x, top - pinSize - 5, selectionWidth, pinSize],
      [left + width + 5, top, selectionWidth, pinSize],
    ]
    const clear = candidates.find(candidate => candidate[0] + selectionWidth <= space.width - 4 &&
      candidate[1] >= 4 && candidate[1] + pinSize <= space.height - 4 &&
      !space.covers.some(cover => overlaps(candidate, cover)) && !boxes.some(box => overlaps(candidate, box)))
    if (clear) return clear
  }
}

type ArtifactPreviewProps = {
  src: string | undefined
  title?: string
  inactive?: boolean
  bridge: PreviewBridge
  threads: NumberedThread[]
  activeThread?: string
  attachmentOutline?: Box[]
  space: PreviewSpace
  scale: number
  showPins: boolean
  selectionAction?: { kind: 'comment' | 'replacement', activate: () => void }
  onOpenThread: (thread: Thread, opener: HTMLButtonElement) => void
  onPinLost: () => void
}

export function ArtifactPreview({ src, title = 'Artifact preview', inactive, bridge, threads, activeThread, attachmentOutline, space, scale, showPins, selectionAction,
                                  onOpenThread, onPinLost }: ArtifactPreviewProps) {
  const { closed, generation, frame, loaded, phase, highlight } = bridge
  const switching = bridge.modePending || (bridge.mode !== 'browse' && phase.state !== 'ready')
  const focusedPin = useRef<string | null>(null)
  const firstBox = highlight?.boxes[0]
  const selectionBox = selectionAction && bridge.selection ? placeSelection(bridge.selection.boxes, space) : undefined
  const pinScale = 1 / Math.min(scale, 1)
  const pins = showPins ? placePins(bridge, threads, space, pinSize * pinScale) : []

  useLayoutEffect(() => {
    if (focusedPin.current && !pins.some(pin => pin.item.thread.thread === focusedPin.current)) {
      focusedPin.current = null
      if (document.activeElement === document.body) onPinLost()
    }
  })

  return <div className="absolute inset-0 isolate overflow-hidden bg-field">
    {!closed && src && <iframe key={generation} ref={frame} sandbox="allow-scripts" inert={inactive || switching}
      className={'artifact-frame block size-full border-0 bg-[Canvas]' + (switching ? ' pointer-events-none' : '')}
      title={title} src={src + (src.includes('?') ? '&' : '?') + 'generation=' + generation}
      referrerPolicy="no-referrer" onLoad={loaded} />}
    {/* WebKit can route touches into an inert frame before the board sees pointerdown. */}
    {inactive && !closed && src && <div aria-hidden="true" className="absolute inset-0 touch-none" />}
    {!closed && phase.state === 'ready' && !highlight && !!attachmentOutline?.length &&
      <div aria-hidden="true" className="inspect-overlay pointer-events-none absolute inset-0 z-[1]">
        {attachmentOutline.map(([left, top, width, height], index) =>
          <div key={index} data-scena-attachment-outline style={{ left, top, width, height }}
            className="attachment-outline absolute" />)}
      </div>}
    {!closed && phase.state === 'ready' && highlight &&
      <div aria-hidden="true" data-glide={highlight.glide || undefined}
        className="inspect-overlay pointer-events-none absolute inset-0 z-[1]">
        {highlight.boxes.map(([left, top, width, height], index) =>
          <div key={index} data-scena-outline style={{ left, top, width, height }}
            className="inspect-outline absolute" />)}
        {firstBox && highlight.hint && <span
          className="inspect-label absolute max-w-[min(12rem,65%)] truncate rounded-control px-1.5 py-0.5 text-xs font-medium"
          style={{ left: `clamp(0px, ${firstBox[0]}px, 100% - min(12rem, 65%))`, top: Math.max(0, firstBox[1] - 21) }}>
          {highlight.hint}</span>}
      </div>}
    {selectionAction && selectionBox && <div data-ui className="absolute z-[3] w-[116px] touch:hidden"
      style={{ left: selectionBox[0], top: selectionBox[1] }}>
      <ReviewButton aria-label={selectionAction.kind === 'comment' ? 'Comment on selection' : undefined}
        primary className="inline-flex items-center gap-1.5 px-3 text-[.875rem] shadow-lift"
        onMouseDown={event => event.preventDefault()} onClick={selectionAction.activate}>
        {selectionAction.kind === 'comment' ? <><Icon name="comment" />Comment</> : 'Use selection'}
      </ReviewButton>
    </div>}
    {!!pins.length && <div aria-label="Thread pins" className="pointer-events-none absolute inset-0 z-[2]">
      {pins.map(({ item, box: [left, top] }) => {
        const { thread, number } = item
        const approximate = bridge.geometry.get(thread.thread)?.status === 'ambiguous'
        return <ReviewButton key={thread.thread}
          aria-label={`Thread ${number}: ${threadTitle(thread.original_target)}${approximate ? ', approximate location' : ''}`}
          aria-current={activeThread === thread.thread ? 'true' : undefined} data-thread-pin={thread.thread}
          data-ui
          className="review-pin-button group pointer-events-auto absolute grid size-11 place-items-center p-0 enabled:hover:bg-transparent"
          style={{ left, top, scale: pinScale, transformOrigin: 'top left' }} onFocus={() => { focusedPin.current = thread.thread }}
          onBlur={event => { if (event.relatedTarget) focusedPin.current = null }}
          onClick={event => onOpenThread(thread, event.currentTarget)}>
          <span className={'review-pin grid min-h-[29px] min-w-[29px] place-items-center rounded-full border px-1 text-xs font-bold tabular-nums group-hover:bg-accent group-hover:text-accent-ink' +
            (approximate ? ' border-dashed border-muted bg-panel text-action' : ' border-solid border-action bg-action text-on-action')}>
            {number}
          </span>
        </ReviewButton>
      })}
    </div>}
  </div>
}

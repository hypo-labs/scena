import { useState } from 'react'
import { Tour, useTour } from '../ui/tour'
import type { TourStep } from '../ui/tour'

export function useCanvasTour(user?: string) {
  const tour = useTour('canvas', user)
  const [progress, setProgress] = useState<'area' | 'artifact' | 'inspect' | 'posted'>('area')
  return {
    ...tour, progress,
    start() { setProgress('area'); tour.start() },
    note() { if (tour.phase === 'active') setProgress('artifact') },
    inspect() { if (tour.phase === 'active') setProgress('inspect') },
    posted() { if (tour.phase === 'active') setProgress('posted') },
  }
}

export function CanvasTour({ tour, canComment, canSend, hasArtifact, picking, composing, thread, review, small }: {
  tour: ReturnType<typeof useCanvasTour>, canComment: boolean, canSend: boolean, hasArtifact: boolean,
  picking: boolean, composing: boolean, thread: boolean, review: boolean, small: boolean,
}) {
  const [delivery, setDelivery] = useState(false)
  const total = !canComment ? 2 : hasArtifact ? 7 : 4
  function current(): TourStep {
    if (!canComment) return { index: 1, target: '.canvas-dock', title: 'Explore the canvas',
      text: 'Pan and zoom to inspect the layout. Open Threads in the dock or under More tools to read discussions.',
      next: { label: 'Next', run: () => setDelivery(true) } }
    if (picking) return { index: 2, target: '.agent-region-guide', title: 'Mark an area',
      text: 'Drag a box around the part you want to discuss. Use the arrow keys and Enter if you prefer.' }
    if (composing) return { index: 3, target: '.canvas-discussion textarea', title: 'Post a canvas note',
      text: 'Describe what you see and choose Post comment. Anyone with canvas access can read it.' +
        (canSend ? ' Send to agent also queues a real request.' : '') }
    if (tour.progress === 'posted' || thread && !hasArtifact) return {
      index: total, target: thread ? '.canvas-thread-header' : undefined, title: 'Follow the conversation',
      text: 'Open Threads to check replies. If you requested an edit, check the revised artifact before resolving the thread.', finish: true }
    if (review && tour.progress === 'inspect') {
      if (delivery) return { index: 7, target: '[data-tour="delivery"]', title: 'Check before posting',
        text: canSend ? 'Post and send queues a real request. Leave Send to agent off to post only to the review.' :
          'Post comment saves the discussion with the selected element.' }
      return { index: 6, target: '[data-tour="comment"]', title: 'Write an HTML comment',
        text: 'Explain what should change on this element. Pressing Enter posts your comment.',
        next: { label: canSend ? 'Choose delivery' : 'How to post', run: () => setDelivery(true) } }
    }
    if (tour.progress === 'inspect') return { index: 5, title: 'Pick the element',
      text: 'Select a heading or button in the HTML preview to attach your comment.' }
    if (thread) return { index: 4, target: '.canvas-thread-header', title: 'Return to the canvas',
      text: 'Close the conversation to try commenting on an HTML element.', finish: true }
    if (tour.progress === 'artifact' && hasArtifact) return { index: 4, target: '[data-tour="artifact"]',
      title: 'Comment on the HTML', text: 'Choose Comment on artifact on the preview label or in its actions menu.', finish: true }
    return { index: 1, target: small ? '[data-tour="options"]' : '.canvas-comment-area', title: 'Start with the layout',
      text: small ? 'Open Canvas options and choose Comment area.' : 'Choose Comment area to mark part of the canvas.' }
  }
  const step = !canComment && delivery ? { index: 2, title: 'Read a thread',
    text: 'Choose an existing pin to see the conversation. You need comment access to reply.', finish: true } : current()
  return <Tour tour={tour} total={total} step={step} />
}

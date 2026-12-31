import { instanceName } from '../instance'
import { useState } from 'react'
import { Tour, useTour } from '../ui/tour'
import type { TourStep } from '../ui/tour'

export function useReviewTour(user?: string) {
  const tour = useTour('review', user)
  const [posted, setPosted] = useState<'comment' | 'queued'>()
  return {
    ...tour, posted,
    start() { setPosted(undefined); tour.start() },
    onPost(sent: boolean) { if (tour.phase === 'active') setPosted(sent ? 'queued' : 'comment') },
  }
}

export function ReviewTour({ tour, expanded, inspecting, page, canWrite, canSend, canResolve }: {
  tour: ReturnType<typeof useReviewTour>, expanded: boolean, inspecting: boolean, page: string,
  canWrite: boolean, canSend: boolean, canResolve: boolean,
}) {
  const [delivery, setDelivery] = useState(false)
  const total = canWrite ? 7 : 3
  const threads = { index: total - 1, target: '[data-tour="threads"]',
    title: tour.posted === 'queued' ? 'Your request is queued' : tour.posted ? 'Your comment is saved' : 'Open Threads',
    text: tour.posted === 'queued' ? 'An agent can pick it up when connected. Open Threads to follow replies.' :
      'Open Threads to find discussions and return to the part of the artifact each person marked.' }
  function current(): TourStep {
    if (page === 'compose') {
      if (!delivery) return { index: 4, target: '[data-tour="comment"]', title: 'Write a comment',
        text: 'Describe what should change. This is a live review. Pressing Enter posts the comment.',
        next: { label: canSend ? 'Choose delivery' : 'How to post', run: () => setDelivery(true) } }
      return { index: 5, target: '[data-tour="delivery"]', title: canSend ? 'Choose who gets it' : 'Post your comment',
        text: canSend ? 'Post comment keeps the discussion here. Select Send to agent and Post and send to queue a request.' :
          'Choose Post comment to save your note with the selected target. Anyone with review access can read it.' }
    }
    if (page === 'conversation' || page === 'list') return { index: total, target: page === 'list'
      ? '.inbox-drawer[data-page="list"] [data-thread-row], .inbox-drawer[data-page="list"]:not(:has([data-thread-row])) .inbox-heading'
      : '.inbox-heading',
      title: 'Check the revision', text: 'Open a thread to see its target and replies. Check the updated artifact.' +
        (canResolve ? ' Resolve the thread when the change answers the comment.' : ''), finish: true }
    if (inspecting) return { index: 3, movable: true, title: 'Select an element',
      text: `Pick a heading, button or image in the preview. ${instanceName} attaches your comment to that element.` }
    if (!expanded) return { index: tour.posted ? 6 : 1, target: '[data-tour="expand"]',
      title: 'Open the review tools', text: 'Select the chevron at the bottom of the preview.' }
    if (!canWrite || tour.posted) return threads
    return { index: 2, target: '[data-tour="pick"]', title: 'Comment on an element',
      text: 'Choose Comment to mark a heading, button or image.' }
  }
  return <Tour tour={tour} total={total} step={current()} />
}

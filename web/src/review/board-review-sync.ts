export type PreviewPriority = 'offscreen' | 'visible' | 'active' | 'capture'

export type ReviewRead<T> =
  | { status: 'ready', snapshot: T }
  | { status: 'denied' | 'signed-out' | 'unavailable' }

type Loader<T> = (signal: AbortSignal) => Promise<ReviewRead<T>>
type Listener<T> = (result: ReviewRead<T>) => void

const pollInterval = { active: 1000, visible: 4000, offscreen: 8000, capture: Infinity }

class ReviewPoll<T> {
  readonly listeners = new Map<Listener<T>, PreviewPriority>()
  private latest?: ReviewRead<T>
  private timer = 0
  private started = -Infinity
  private pending?: { controller: AbortController, promise: Promise<void> }

  constructor(private readonly load: Loader<T>) {}

  watch(listener: Listener<T>, priority: PreviewPriority) {
    this.listeners.set(listener, priority)
    if (this.latest && !this.pending) listener(this.latest)
    this.schedule()
  }

  schedule() {
    clearTimeout(this.timer)
    if (this.pending) return
    const delay = Math.min(...[...this.listeners.values()].map(priority => {
      if (priority === 'offscreen' && !this.latest) return Infinity
      if (priority === 'capture' && !this.latest) return 0
      return pollInterval[priority]
    }))
    if (Number.isFinite(delay)) {
      this.timer = window.setTimeout(() => void this.refresh(), Math.max(0, this.started + delay - performance.now()))
    }
  }

  refresh(revalidate = false): Promise<void> {
    if (this.pending && !revalidate) return this.pending.promise
    this.stop()
    this.started = performance.now()
    const controller = new AbortController()
    const promise = this.load(controller.signal)
      .catch((): ReviewRead<T> => ({ status: 'unavailable' }))
      .then(result => {
        if (controller.signal.aborted) return
        this.latest = result
        for (const listener of this.listeners.keys()) listener(result)
        this.pending = undefined
        this.schedule()
      })
    this.pending = { controller, promise }
    return promise
  }

  revalidate() {
    // A card that has never been visible holds no review data.
    if (this.latest || this.pending) void this.refresh(true)
  }

  stop() {
    clearTimeout(this.timer)
    this.pending?.controller.abort()
    this.pending = undefined
  }
}

export class BoardReviewSync<T> {
  private readonly reviews = new Map<string, ReviewPoll<T>>()

  watch(id: string, load: Loader<T>, listener: Listener<T>, priority: PreviewPriority) {
    // Subscribe each placement only once it enters the viewport. Keep its
    // subscription afterwards so panning preserves the live iframe.
    let review: ReviewPoll<T> | undefined
    const prioritize = (next: PreviewPriority) => {
      if (review) {
        review.listeners.set(listener, next)
        review.schedule()
      } else if (next !== 'offscreen') {
        review = this.reviews.get(id) ?? new ReviewPoll(load)
        this.reviews.set(id, review)
        review.watch(listener, next)
      }
    }
    prioritize(priority)
    return {
      prioritize,
      stop: () => {
        if (!review) return
        review.listeners.delete(listener)
        if (review.listeners.size) {
          review.schedule()
        } else {
          review.stop()
          this.reviews.delete(id)
        }
      },
    }
  }

  async refresh(id: string, revalidate = false) {
    await this.reviews.get(id)?.refresh(revalidate)
  }

  revalidate() {
    for (const review of this.reviews.values()) review.revalidate()
  }
}

export type ReviewWatch = ReturnType<BoardReviewSync<unknown>['watch']>

import type { Clock } from './clock'

export type FailReason = 'refused' | 'reset' | 'overflow'

export interface Job {
  dur: number
  onStart?: () => void
  onDone: () => void
  onFail: (reason: FailReason) => void
}
interface Live extends Job {
  live: boolean
  started: boolean
}

/** A resource with limited parallel capacity and a waiting line in front of it. */
export class Station {
  up = true
  paused = false
  /** Added to every operation while a latency fault is active. */
  extra = 0
  /** Multiplies every operation while a slowdown fault is active. */
  factor = 1
  private queue: Live[] = []
  private active = new Set<Live>()
  private busyArea = 0
  private lastChange = 0

  constructor(
    private clock: Clock,
    public cap: number,
    public limit = Infinity,
  ) {}

  get waiting() {
    return this.queue.length
  }
  get busy() {
    return this.active.size
  }

  /** Returns a cancel function that only works while the job is still waiting. */
  submit(job: Job): () => void {
    const j: Live = { ...job, live: true, started: false }
    if (!this.up) {
      job.onFail('refused')
      return () => {}
    }
    if (this.active.size < this.cap && !this.paused) this.begin(j)
    else if (this.queue.length >= this.limit) job.onFail('overflow')
    else this.queue.push(j)
    return () => {
      if (j.started || !j.live) return
      j.live = false
      const i = this.queue.indexOf(j)
      if (i >= 0) this.queue.splice(i, 1)
    }
  }

  private track() {
    this.busyArea += this.active.size * (this.clock.now - this.lastChange)
    this.lastChange = this.clock.now
  }

  private begin(j: Live) {
    this.track()
    j.started = true
    this.active.add(j)
    j.onStart?.()
    this.clock.after(j.dur * this.factor + this.extra, () => {
      if (!j.live) return
      this.track()
      j.live = false
      this.active.delete(j)
      j.onDone()
      this.pump()
    })
  }

  pump() {
    while (this.up && !this.paused && this.active.size < this.cap && this.queue.length) this.begin(this.queue.shift()!)
  }

  setPaused(p: boolean) {
    this.paused = p
    this.pump()
  }

  setUp(up: boolean) {
    this.up = up
    if (up) return this.pump()
    this.track()
    const lost = [...this.active, ...this.queue]
    this.active.clear()
    this.queue = []
    for (const j of lost) {
      j.live = false
      j.onFail('reset')
    }
  }

  /** Average share of capacity used since the last call. */
  takeUtil(windowMs: number): number {
    this.track()
    const u = this.busyArea / (this.cap * windowMs)
    this.busyArea = 0
    return Math.min(1, u)
  }
}

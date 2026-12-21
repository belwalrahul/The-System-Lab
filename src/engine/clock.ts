interface Entry {
  t: number
  n: number
  fn: () => void
}

/** Discrete-event clock: a binary heap of callbacks ordered by virtual time. */
export class Clock {
  now = 0
  private n = 0
  private heap: Entry[] = []

  at(t: number, fn: () => void) {
    const h = this.heap
    const e = { t: Math.max(t, this.now), n: this.n++, fn }
    let i = h.length
    h.push(e)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!before(e, h[p])) break
      h[i] = h[p]
      i = p
    }
    h[i] = e
  }

  after(dt: number, fn: () => void) {
    this.at(this.now + dt, fn)
  }

  runUntil(t: number) {
    while (this.heap.length && this.heap[0].t <= t) {
      const e = this.pop()
      this.now = e.t
      e.fn()
    }
    this.now = t
  }

  private pop(): Entry {
    const h = this.heap
    const top = h[0]
    const last = h.pop()!
    if (h.length) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= h.length) break
        if (c + 1 < h.length && before(h[c + 1], h[c])) c++
        if (!before(h[c], last)) break
        h[i] = h[c]
        i = c
      }
      h[i] = last
    }
    return top
  }
}

// Ties break by insertion order, which keeps runs deterministic.
const before = (a: Entry, b: Entry) => a.t < b.t || (a.t === b.t && a.n < b.n)

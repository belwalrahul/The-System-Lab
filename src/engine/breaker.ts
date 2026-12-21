import type { BreakerState } from './types'

/** Closed, then open after N failures in a row, then half-open probes decide what happens next. */
export class Breaker {
  state: BreakerState = 'closed'
  private failures = 0
  private successes = 0
  private openedAt = 0
  private probing = false

  constructor(private onChange: (s: BreakerState, why: string) => void) {}

  /** Asks to make a call. In half-open only one probe is let through at a time. */
  allow(now: number, openMs: number): boolean {
    if (this.state === 'open') {
      if (now - this.openedAt < openMs) return false
      this.successes = 0
      this.probing = false
      this.set('half-open', 'testing with one request at a time')
    }
    if (this.state === 'half-open') {
      if (this.probing) return false
      this.probing = true
    }
    return true
  }

  record(ok: boolean, now: number, threshold: number) {
    if (this.state === 'open') return
    this.probing = false
    if (ok) {
      this.failures = 0
      if (this.state === 'half-open' && ++this.successes >= 3) this.set('closed', '3 probes in a row succeeded')
      return
    }
    this.failures++
    if (this.state === 'half-open' || this.failures >= threshold) {
      const why = this.state === 'half-open' ? 'probe failed' : `${this.failures} failures in a row`
      this.openedAt = now
      this.failures = 0
      this.set('open', why)
    }
  }

  reset() {
    this.failures = this.successes = 0
    this.probing = false
    if (this.state !== 'closed') this.set('closed', 'breaker switched off')
  }

  private set(s: BreakerState, why: string) {
    this.state = s
    this.onChange(s, why)
  }
}

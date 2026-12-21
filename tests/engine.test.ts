import { describe, expect, it } from 'vitest'
import { Breaker } from '../src/engine/breaker'
import { CHALLENGES } from '../src/engine/challenges'
import { Clock } from '../src/engine/clock'
import { DEFAULT_CONFIG, DEFAULT_WORKLOAD } from '../src/engine/config'
import { compare, configDiff, hypotheses, recovery, toMarkdown } from '../src/engine/report'
import { runAsync, runSync, snapshotAt } from '../src/engine/run'
import { Sim } from '../src/engine/sim'
import { Station } from '../src/engine/station'
import type { Config, RunSpec, ScheduledFault, Workload } from '../src/engine/types'

const spec = (c: Partial<Config> = {}, w: Partial<Workload> = {}, faults: ScheduledFault[] = [], durationS = 40): RunSpec => ({
  name: 'test', config: { ...DEFAULT_CONFIG, ...c }, workload: { ...DEFAULT_WORKLOAD, ...w }, seed: 42, durationS, faults,
})

describe('building blocks', () => {
  it('runs callbacks in time order, then insertion order', () => {
    const c = new Clock()
    const seen: string[] = []
    c.at(5, () => seen.push('late'))
    c.at(1, () => seen.push('a'))
    c.at(1, () => seen.push('b'))
    c.runUntil(10)
    expect(seen).toEqual(['a', 'b', 'late'])
    expect(c.now).toBe(10)
  })

  it('queues work beyond capacity and can cancel it only while it waits', () => {
    const c = new Clock()
    const s = new Station(c, 1)
    const done: number[] = []
    const job = (n: number) => ({ dur: 10, onDone: () => done.push(n), onFail: () => {} })
    const cancelFirst = s.submit(job(1))
    const cancelSecond = s.submit(job(2))
    s.submit(job(3))
    cancelFirst()
    cancelSecond()
    c.runUntil(100)
    expect(done).toEqual([1, 3])
  })

  it('opens the breaker after the threshold and closes it after three good probes', () => {
    const states: string[] = []
    const b = new Breaker((s) => states.push(s))
    for (let i = 0; i < 3; i++) { b.allow(0, 1000); b.record(false, 0, 3) }
    expect(b.allow(500, 1000)).toBe(false)
    expect(b.allow(1000, 1000)).toBe(true)
    expect(b.allow(1000, 1000)).toBe(false) // only one probe at a time
    b.record(true, 1001, 3)
    for (let i = 0; i < 2; i++) { expect(b.allow(1002, 1000)).toBe(true); b.record(true, 1002, 3) }
    expect(states).toEqual(['open', 'half-open', 'closed'])
  })
})

describe('simulation', () => {
  it('gives identical results for the same seed, sliced or not', async () => {
    const s = spec({}, {}, [{ kind: 'down', target: 'db', amount: 0, atS: 10, durationS: 8 }])
    const a = runSync(s)
    const b = await runAsync(s)
    expect(b.summary).toEqual(a.summary)
    expect(b.events).toEqual(a.events)
    expect(b.snapshots).toEqual(a.snapshots)
  })

  it('sends the same requests to different architectures', () => {
    const a = runSync(spec({ replicas: 1 }))
    const b = runSync(spec({ replicas: 4, cache: false }))
    const offered = (r: typeof a) => r.snapshots.map((s) => s.offered)
    expect(offered(b)).toEqual(offered(a))
  })

  it('accounts for every request once traffic stops', () => {
    const sim = new Sim({ ...DEFAULT_CONFIG, retries: 4, backoff: 'none' }, { ...DEFAULT_WORKLOAD, rps: 700 }, { seed: 3 })
    sim.inject({ kind: 'slow', target: 'db', amount: 10, durationS: 5 })
    sim.advance(8000)
    sim.inject({ kind: 'down', target: 'api-1', amount: 0, durationS: 3 })
    sim.advance(7000)
    sim.stopTraffic()
    sim.advance(10000)
    const offered = sim.snapshots.reduce((n, s) => n + s.offered, 0)
    expect(sim.summary().requests).toBe(offered)
  })

  it('keeps a request inside its own time span and leaves no span open', () => {
    const r = runSync(spec({}, { rps: 300 }, [{ kind: 'slow', target: 'db', amount: 30, atS: 10, durationS: 10 }]))
    for (const t of r.traces) for (const s of t.spans) {
      expect(s.end).toBeGreaterThanOrEqual(s.start)
      expect(s.start).toBeGreaterThanOrEqual(t.start)
      expect(s.end).toBeLessThanOrEqual(t.end + 0.001)
    }
  })

  it('reads less from the database when the cache is on', () => {
    const on = runSync(spec())
    const off = runSync(spec({ cache: false }))
    expect(on.summary.dbUtil).toBeLessThan(off.summary.dbUtil * 0.6)
    expect(on.summary.p50!).toBeLessThan(off.summary.p50!)
  })

  it('routes around a dead replica, then brings it back', () => {
    const r = runSync(spec({}, {}, [{ kind: 'down', target: 'api-1', amount: 0, atS: 10, durationS: 10 }]))
    const mid = snapshotAt(r, 16000)!
    expect(mid.nodes['api-1'].rps).toBe(0)
    expect(mid.errorRate).toBe(0)
    expect(snapshotAt(r, 30000)!.nodes['api-1'].rps).toBeGreaterThan(20)
    expect(r.events.filter((e) => e.type === 'routing').map((e) => e.level)).toEqual(['warn', 'good'])
  })

  it('makes a slow database worse with eager retries, and better with a breaker', () => {
    const f: ScheduledFault[] = [{ kind: 'slow', target: 'db', amount: 20, atS: 10, durationS: 15 }]
    const storm = runSync(spec({ retries: 5, backoff: 'none', breaker: false, timeoutMs: 300 }, { rps: 200 }, f))
    const calm = runSync(spec({ retries: 1, timeoutMs: 300 }, { rps: 200 }, f))
    expect(storm.summary.retries).toBeGreaterThan(calm.summary.retries * 20)
    expect(calm.summary.errorRate).toBeLessThan(storm.summary.errorRate)
  })

  it('applies configuration changes to a running system', () => {
    const sim = new Sim(DEFAULT_CONFIG, DEFAULT_WORKLOAD, { seed: 1, keepS: 60 })
    sim.advance(5000)
    sim.inject({ kind: 'down', target: 'cache', amount: 0, durationS: 100 })
    sim.configure({ ...DEFAULT_CONFIG, replicas: 5, cache: false, queue: false })
    sim.advance(5000)
    expect(Object.keys(sim.snapshots.at(-1)!.nodes)).toEqual(['client', 'lb', 'api-1', 'api-2', 'api-3', 'api-4', 'api-5', 'db'])
    expect(sim.faults).toEqual([])
    sim.configure({ ...DEFAULT_CONFIG, replicas: 1 })
    sim.advance(5000)
    expect(sim.snapshots.at(-1)!.errorRate).toBe(0)
  })

  it('forgets history older than the limit', () => {
    const sim = new Sim(DEFAULT_CONFIG, DEFAULT_WORKLOAD, { seed: 1, keepS: 10 })
    sim.advance(60000)
    expect(sim.snapshots.length).toBeLessThanOrEqual(11)
  })
})

describe('reports', () => {
  const fault: ScheduledFault[] = [{ kind: 'down', target: 'db', amount: 0, atS: 12, durationS: 10 }]
  const a = runSync(spec())
  const b = runSync({ ...spec({ dbPool: 4 }, {}, fault), name: 'Broken' })

  it('measures detection and recovery', () => {
    const r = recovery(b)!
    expect(r.detectedAt!).toBeGreaterThanOrEqual(12000)
    expect(r.detectedAt!).toBeLessThan(15000)
    expect(r.recoveredAt!).toBeGreaterThanOrEqual(22000)
    expect(recovery(a)).toBeNull()
  })

  it('describes the difference and exports it', () => {
    expect(configDiff(a.spec.config, b.spec.config)).toEqual([{ key: 'dbPool', label: 'Database connections', from: '12', to: '4' }])
    expect(compare(a, b).find((r) => r.label === 'Error rate')!.better).toBe(false)
    const md = toMarkdown(a, b)
    expect(md).toContain('hypotheses, not yet proven')
    expect(md).toContain('PostgreSQL unreachable')
  })

  it('makes no claims about a healthy run', () => {
    expect(hypotheses(a)).toEqual([])
  })
})

describe('challenges', () => {
  const longestStreak = (c: (typeof CHALLENGES)[number], fix?: Partial<Config>) => {
    const sim = new Sim(c.config, c.workload, { seed: 11 })
    sim.advance(8000)
    if (c.fault) sim.inject(c.fault)
    sim.advance(12000)
    if (fix) sim.configure({ ...c.config, ...fix })
    const from = sim.snapshots.length
    sim.advance(60000)
    let run = 0
    let best = 0
    for (const s of sim.snapshots.slice(from)) best = Math.max(best, (run = c.pass(s) ? run + 1 : 0))
    return best
  }
  for (const c of CHALLENGES) {
    it(`"${c.title}" fails untouched and has a working solution`, () => {
      expect(longestStreak(c)).toBeLessThan(c.holdS)
      expect(longestStreak(c, c.solution)).toBeGreaterThanOrEqual(c.holdS)
    })
  }
})

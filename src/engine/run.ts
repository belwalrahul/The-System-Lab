import { Sim } from './sim'
import type { Recording, Run, RunSpec, Snapshot } from './types'

let n = 0

function prepare(spec: RunSpec): Sim {
  const sim = new Sim(spec.config, spec.workload, { seed: spec.seed, durationS: spec.durationS })
  for (const f of spec.faults) sim.clock.at(f.atS * 1000, () => sim.inject(f))
  return sim
}

function collect(spec: RunSpec, sim: Sim): Run {
  return {
    id: `run-${++n}`, spec, snapshots: sim.snapshots, events: sim.events, traces: sim.traces,
    jobs: sim.jobs, summary: sim.summary(),
  }
}

export function runSync(spec: RunSpec): Run {
  const sim = prepare(spec)
  sim.advance(spec.durationS * 1000)
  return collect(spec, sim)
}

/** Same result as runSync, but gives the page a chance to draw between slices. */
export async function runAsync(spec: RunSpec, onProgress?: (x: number) => void): Promise<Run> {
  const sim = prepare(spec)
  for (let s = 0; s < spec.durationS; s += 2) {
    sim.advance(Math.min(2, spec.durationS - s) * 1000)
    onProgress?.(Math.min(1, (s + 2) / spec.durationS))
    await new Promise((r) => setTimeout(r))
  }
  return collect(spec, sim)
}

export interface SweepPoint {
  rps: number
  p95: number | null
  errorRate: number
  throughput: number
}

/** Runs the same architecture at rising request rates to find where it stops keeping up. */
export async function sweep(base: RunSpec, rates: number[], onPoint: (p: SweepPoint) => void) {
  for (const rps of rates) {
    const r = await runAsync({ ...base, faults: [], durationS: 20, workload: { ...base.workload, rps, shape: 'steady' } })
    // The first seconds only fill the cache, so they are left out.
    const s = r.snapshots.slice(8)
    const p = s.map((x) => x.p95).filter((x): x is number => x !== null).sort((a, b) => a - b)
    const ok = s.reduce((a, x) => a + x.ok, 0)
    const bad = s.reduce((a, x) => a + x.failed, 0)
    onPoint({ rps, p95: p.length ? p[p.length >> 1] : null, errorRate: ok + bad ? bad / (ok + bad) : 0, throughput: ok / s.length })
  }
}

/** The recorded state at a moment. Nothing is simulated here. */
export function snapshotAt(rec: Pick<Recording, 'snapshots'>, t: number): Snapshot | undefined {
  const s = rec.snapshots
  if (!s.length) return
  let lo = 0
  let hi = s.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (s[mid].t <= t) lo = mid
    else hi = mid - 1
  }
  return s[lo]
}

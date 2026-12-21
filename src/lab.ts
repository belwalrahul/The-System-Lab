import { useSyncExternalStore } from 'react'
import { CHALLENGES, type Challenge } from './engine/challenges'
import { DEFAULT_CONFIG, DEFAULT_WORKLOAD } from './engine/config'
import { runAsync } from './engine/run'
import { Sim } from './engine/sim'
import type { Config, FaultSpec, Recording, Run, RunSpec, Snapshot, Workload } from './engine/types'

const KEEP_S = 300
const WARMUP_S = 40
const DONE_KEY = 'system-lab.solved'

function loadSolved(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(DONE_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** The one live system every view looks at, plus the finished runs. */
class Lab {
  sim: Sim
  seed = 42
  playing = true
  speed = 1
  runs: Run[] = []
  preparing = true
  challenge: { def: Challenge; streak: number; best: number; solved: boolean; seen: number } | null = null
  solved = loadSolved()
  /** What the request explorer and the replay should show when opened from elsewhere. */
  focus: { rec: string; trace?: string; t?: number } = { rec: 'live' }

  private version = 0
  private listeners = new Set<() => void>()
  private lastNotify = 0

  constructor() {
    this.sim = this.fresh(DEFAULT_CONFIG, DEFAULT_WORKLOAD)
    void this.starterRuns()
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  getVersion = () => this.version
  notify() {
    this.version++
    for (const l of this.listeners) l()
  }

  private fresh(config: Config, workload: Workload) {
    const sim = new Sim(config, workload, { seed: this.seed, keepS: KEEP_S })
    sim.advance(WARMUP_S * 1000)
    return sim
  }

  get config() {
    return this.sim.config
  }
  get workload() {
    return this.sim.workload
  }
  get now(): Snapshot {
    return this.sim.snapshots[this.sim.snapshots.length - 1]
  }
  get live(): Recording {
    const { snapshots, events, traces, jobs, config, workload } = this.sim
    return {
      id: 'live', snapshots, events, traces, jobs,
      spec: { name: 'Live system', config, workload, seed: this.seed, durationS: KEEP_S, faults: [] },
    }
  }
  recording(id: string): Recording {
    return this.runs.find((r) => r.id === id) ?? this.live
  }

  /** Called once per animation frame. */
  frame(dtMs: number, wall: number) {
    if (this.playing) {
      this.sim.advance(dtMs * this.speed)
      this.judgeChallenge()
    }
    if (this.playing && wall - this.lastNotify > 250) {
      this.lastNotify = wall
      this.notify()
    }
  }

  setPlaying(p: boolean) { this.playing = p; this.notify() }
  setSpeed(s: number) { this.speed = s; this.notify() }
  setWorkload(w: Partial<Workload>) { this.sim.workload = { ...this.sim.workload, ...w }; this.notify() }
  configure(c: Config) { this.sim.configure(c); this.notify() }
  inject(f: FaultSpec) { this.sim.inject(f); this.playing = true; this.notify() }
  clearFault(id: number) { this.sim.clearFault(id); this.notify() }

  reset(config: Config = this.config, workload: Workload = this.workload) {
    this.challenge = null
    this.sim = this.fresh(config, workload)
    this.playing = true
    this.notify()
  }

  startChallenge(def: Challenge) {
    this.sim = this.fresh(def.config, def.workload)
    if (def.fault) this.sim.inject(def.fault)
    this.challenge = { def, streak: 0, best: 0, solved: false, seen: this.sim.now }
    this.playing = true
    this.notify()
  }
  leaveChallenge() {
    this.reset(DEFAULT_CONFIG, DEFAULT_WORKLOAD)
  }

  private judgeChallenge() {
    const c = this.challenge
    if (!c || c.solved) return
    for (const s of this.sim.snapshots.slice(-10)) {
      if (s.t <= c.seen) continue
      c.seen = s.t
      c.streak = c.def.pass(s) ? c.streak + 1 : 0
      c.best = Math.max(c.best, c.streak)
      if (c.streak < c.def.holdS) continue
      c.solved = true
      if (!this.solved.includes(c.def.id)) this.solved = [...this.solved, c.def.id]
      try { localStorage.setItem(DONE_KEY, JSON.stringify(this.solved)) } catch { /* private mode */ }
      return
    }
  }

  async run(spec: RunSpec, onProgress?: (x: number) => void): Promise<Run> {
    const run = await runAsync(spec, onProgress)
    this.runs = [...this.runs, run]
    this.notify()
    return run
  }
  removeRun(id: string) {
    this.runs = this.runs.filter((r) => r.id !== id)
    this.notify()
  }

  /** Real runs computed on load, so Replay and Reports open with something to look at. */
  private async starterRuns() {
    const base = { workload: { ...DEFAULT_WORKLOAD, rps: 200 }, seed: this.seed, durationS: 60 }
    const slowDb = [{ kind: 'slow' as const, target: 'db', amount: 20, atS: 15, durationS: 20 }]
    const eager: Config = { ...DEFAULT_CONFIG, retries: 5, backoff: 'none', breaker: false, timeoutMs: 300 }
    await new Promise((r) => setTimeout(r, 50))
    await this.run({ ...base, name: 'Healthy baseline', config: DEFAULT_CONFIG, faults: [] })
    await this.run({ ...base, name: 'Retry storm', config: eager, faults: slowDb })
    await this.run({ ...base, name: 'Retry storm with breaker', config: { ...eager, breaker: true, retries: 1 }, faults: slowDb })
    await this.run({ ...base, name: 'API 1 crash', config: DEFAULT_CONFIG, faults: [{ kind: 'down', target: 'api-1', amount: 0, atS: 15, durationS: 20 }] })
    this.preparing = false
    this.notify()
  }
}

export const lab = new Lab()
export { CHALLENGES }

/** Re-renders the caller about four times a second while the system runs. */
export function useLab(): Lab {
  useSyncExternalStore(lab.subscribe, lab.getVersion)
  return lab
}

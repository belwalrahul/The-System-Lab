import { useSyncExternalStore } from 'react'
import { fromGithub, fromHandle, type Imported, type Progress } from './analyze/files'
import { forget, keep, kept } from './keep'
import { Agent, readRecording, type Capture, type RuntimeData } from './analyze/runtime'
import { readSnapshot, takeSnapshot, type ProjectSnapshot } from './analyze/snapshot'
import type { Loc, Project } from './analyze/types'

const read = <T,>(k: string, d: T): T => { try { return (JSON.parse(localStorage.getItem(k) ?? 'null') as T) ?? d } catch { return d } }
const write = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)) } catch { /* storage can be full or blocked */ } }

export type Mark = 'acknowledged' | 'investigating'

/** Everything about the opened project. Source code stays in this browser: in memory, and in its storage until the project is closed. */
class ProjectStore {
  pending: Imported | null = null
  project: Project | null = null
  progress: Progress | null = null
  error = ''
  runtime: RuntimeData | null = null
  mode: 'recorded' | 'live' | null = null
  /** True while a connected project is not answering, usually because it is restarting. */
  waiting = false
  agent: Agent | null = null
  /** Selection is shared, so moving between the map and the code keeps your place. */
  comp: string | null = null
  loc: Loc | null = null
  finding: string | null = null
  route: string | null = null
  trace: string | null = null
  marks: Record<string, Mark> = {}
  snapshots: ProjectSnapshot[] = []
  /** True while the project from before a reload is being opened again. */
  restoring = false
  private src: Imported | null = null
  private saveAt = 0
  private ctl: AbortController | null = null
  private timer = 0
  private v = 0
  private subs = new Set<() => void>()

  subscribe = (f: () => void) => { this.subs.add(f); return () => void this.subs.delete(f) }
  version = () => this.v
  set(x: Partial<Pick<ProjectStore, 'comp' | 'loc' | 'finding' | 'route' | 'trace' | 'error' | 'pending'>> = {}) { Object.assign(this, x); this.v++; this.subs.forEach((f) => f()) }

  get busy() { return this.ctl !== null }
  cancel() { this.ctl?.abort() }

  private async job<T>(f: (on: (p: Progress) => void, s: AbortSignal) => Promise<T>): Promise<T | undefined> {
    this.ctl?.abort()
    const ctl = (this.ctl = new AbortController())
    this.error = ''
    this.set()
    try { return await f((p) => { if (this.ctl === ctl) { this.progress = p; this.set() } }, ctl.signal) }
    catch (e) { if (!ctl.signal.aborted) this.error = e instanceof Error ? e.message : 'Something went wrong while reading the project.' }
    finally { if (this.ctl === ctl) { this.ctl = null; this.progress = null; this.set() } }
  }
  /** Step one: read the files and show what would be analysed. */
  async import(f: (on: (p: Progress) => void, s: AbortSignal) => Promise<Imported>) {
    const x = await this.job(f)
    if (x) this.set({ pending: x })
  }
  /** Step two: analyse the files that are left in scope. */
  async analyse(src: Imported) {
    const p = await this.job(async (on, s) => (await import('./analyze/project')).analyze(src, on, s))
    if (!p) return
    const same = this.project?.name === p.name
    if (!same) { this.disconnect(); this.runtime = null; this.mode = null; this.comp = this.loc = this.finding = this.route = this.trace = null }
    this.project = p
    this.src = src
    this.pending = null
    this.marks = read(`system-lab.marks.${p.name}`, {})
    this.snapshots = read<ProjectSnapshot[]>(`system-lab.snapshots.${p.name}`, [])
    this.set()
    this.save()
  }
  /** Keeps the project for the next page load. Live data is written at most every few seconds. */
  private save(soon = false) {
    clearTimeout(this.saveAt)
    const go = () => {
      const src = this.src
      if (!src || !this.project) return
      const { reload: _, handle, ...rest } = src
      void keep({ src: rest, handle, runtime: this.runtime, mode: this.mode, base: this.agent?.base ?? null })
    }
    if (soon) this.saveAt = window.setTimeout(go, 3000)
    else go()
  }
  /** Opens the project from before the reload, and reconnects if it was live. */
  async restore() {
    if (this.project || this.busy) return
    const k = await kept()
    if (!k || this.project) return
    this.restoring = true
    this.set()
    try {
      const h = k.handle as (Parameters<typeof fromHandle>[0] & { queryPermission?(o: object): Promise<string>; requestPermission?(o: object): Promise<string> }) | undefined
      const reload = h ? async () => { if ((await h.queryPermission?.({ mode: 'read' })) !== 'granted') await h.requestPermission?.({ mode: 'read' }); return fromHandle(h, () => {}, new AbortController().signal) }
        : k.src.origin === 'github' && k.src.url ? () => fromGithub(k.src.url!, () => {}, new AbortController().signal) : undefined
      await this.analyse({ ...k.src, handle: h, reload })
      if (!this.project) return
      this.runtime = k.runtime
      this.mode = k.mode === 'live' ? 'recorded' : k.mode
      this.set()
      if (k.mode === 'live' && k.base) await this.connect(k.base).catch(() => this.set({ error: `Your project at ${k.base} is not answering, so it was not reconnected. What was recorded is kept.` }))
    } finally { this.restoring = false; this.set() }
  }
  async refresh() {
    const r = this.project?.source.reload
    if (!r) return
    const x = await this.job(r)
    if (x) await this.analyse({ ...x, reload: r })
  }
  async sample() {
    const { sampleProject, sampleRecording } = await import('./sample')
    await this.analyse(sampleProject())
    if (!this.project) return
    this.runtime = readRecording(await sampleRecording())
    this.mode = 'recorded'
    this.set()
    this.save()
  }
  close() { this.disconnect(); this.project = this.pending = this.runtime = this.mode = this.src = null; void forget(); this.set() }

  mark(id: string, m: Mark | null) {
    const x = { ...this.marks }
    if (m) x[id] = m
    else delete x[id]
    this.marks = x
    write(`system-lab.marks.${this.project!.name}`, x)
    this.set()
  }
  saveSnapshot() {
    const s = takeSnapshot(this.project!)
    this.snapshots = [...this.snapshots, s].slice(-10)
    write(`system-lab.snapshots.${s.name}`, this.snapshots)
    this.set()
    return s
  }
  addSnapshot(text: string) { this.snapshots = [...this.snapshots, readSnapshot(text)]; this.set() }

  loadRecording(text: string) { const r = readRecording(text); this.disconnect(); this.runtime = r; this.mode = 'recorded'; this.trace = null; this.set(); this.save() }
  async connect(address: string) {
    const agent = new Agent(Agent.address(address))
    const info = await agent.info()
    this.disconnect()
    this.agent = agent
    this.mode = 'live'
    this.trace = null
    // Measurements survive a reconnect, so a run before a fix can be compared with one after it.
    const old = this.runtime?.info.project === info.project ? this.runtime : null
    const fresh = (await agent.poll()).filter((t) => !t.experiment && !old?.traces.some((o) => o.id === t.id))
    this.runtime = { info, traces: [...(old?.traces ?? []), ...fresh].slice(-500), captures: old?.captures ?? [] }
    this.set()
    this.save()
    let misses = 0
    const tick = async () => {
      if (this.agent !== agent) return
      try {
        const t = await agent.poll()
        if (this.waiting) this.set({ error: '' })
        this.waiting = false
        misses = 0
        if (t.length && this.runtime) { this.runtime = { ...this.runtime, traces: [...this.runtime.traces, ...t.filter((x) => !x.experiment && !this.runtime!.traces.some((o) => o.id === x.id))].slice(-500) }; this.set(); this.save(true) }
        this.timer = window.setTimeout(tick, 1000)
      } catch {
        if (this.agent !== agent) return
        agent.rewind()
        if (++misses > 150) { this.disconnect(); this.set({ error: 'Your project has been away for a while, so the connection was closed. What was recorded is kept.' }); return }
        this.waiting = true
        this.set()
        this.timer = window.setTimeout(tick, 2000)
      }
    }
    this.timer = window.setTimeout(tick, 1000)
  }
  disconnect() { clearTimeout(this.timer); const was = this.mode === 'live'; this.agent = null; this.waiting = false; if (was) { this.mode = 'recorded'; this.save() } this.set() }
  addCapture(c: Capture) { if (this.runtime) { this.runtime = { ...this.runtime, captures: [...this.runtime.captures, c] }; this.set(); this.save() } }
  recording() { return JSON.stringify({ format: 'system-lab-recording', version: 1, recordedAt: Date.now() / 1000, ...this.runtime }) }
}
export const store = new ProjectStore()
export function useProject() { useSyncExternalStore(store.subscribe, store.version); return store }

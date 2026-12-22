import type { Component, Finding, Loc, Project, Route } from './types'

/** What the agent sends. See agent/system_lab_agent.py. */
export interface RtSpan {
  kind: 'db' | 'cache' | 'http'
  name: string
  caller: { file: string; line: number; function: string } | null
  start: number
  ms: number
  system: string
  hit?: boolean | null
  error: string | null
  timeout?: boolean
}
export interface RtTrace {
  n: number
  id: string
  method: string
  path: string
  route: string | null
  view: string
  at: number
  ms: number
  status: number
  error: string | null
  spans: RtSpan[]
  experiment?: boolean
}
export interface AgentInfo { agent: number; framework: string; python: string; project: string; controls: boolean; databases: Record<string, string>; caches: Record<string, string> }
export interface Result { ms: number; status: number; queries: number; dbMs: number; hits: number; misses: number }
export interface Capture { id: string; name: string; method: string; path: string; route: string; control: string; concurrency: number; at: number; results: Result[]; trace: RtTrace }
export interface RuntimeData { info: AgentInfo; recordedAt?: number; traces: RtTrace[]; captures: Capture[] }

const obj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0)
const s = (x: unknown) => (typeof x === 'string' ? x : '')
const map = (x: unknown) => (obj(x) ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, s(v)])) : {})

/** Data arrives from a server or a file, so every field is checked before use. */
export function readTrace(x: unknown): RtTrace | null {
  if (!obj(x) || !Array.isArray(x.spans)) return null
  return {
    n: n(x.n), id: s(x.id), method: s(x.method), path: s(x.path), route: s(x.route) || null, view: s(x.view), at: n(x.at), ms: n(x.ms), status: n(x.status), error: s(x.error) || null, experiment: x.experiment === true,
    spans: x.spans.filter(obj).filter((y) => y.kind === 'db' || y.kind === 'cache' || y.kind === 'http').map((y) => ({
      kind: y.kind as RtSpan['kind'], name: s(y.name), start: n(y.start), ms: n(y.ms), system: s(y.system), hit: typeof y.hit === 'boolean' ? y.hit : null, error: s(y.error) || null, timeout: typeof y.timeout === 'boolean' ? y.timeout : undefined,
      caller: obj(y.caller) ? { file: s(y.caller.file), line: n(y.caller.line), function: s(y.caller.function) } : null,
    })),
  }
}
export function readInfo(x: unknown): AgentInfo {
  if (!obj(x) || !n(x.agent)) throw new Error('Something answered at this address, but it is not the System Lab agent.')
  return { agent: n(x.agent), framework: s(x.framework), python: s(x.python), project: s(x.project), controls: x.controls === true, databases: map(x.databases), caches: map(x.caches) }
}
export function readRecording(text: string): RuntimeData {
  let x: unknown
  try { x = JSON.parse(text) } catch { throw new Error('This file is not valid JSON.') }
  if (!obj(x) || x.format !== 'system-lab-recording' || !Array.isArray(x.traces)) throw new Error('This is not a System Lab recording.')
  const captures = (Array.isArray(x.captures) ? x.captures : []).filter(obj).flatMap((c, i): Capture[] => {
    const trace = readTrace(c.trace)
    if (!trace || !Array.isArray(c.results)) return []
    return [{ id: s(c.id) || `c${i}`, name: s(c.name), method: s(c.method), path: s(c.path), route: s(c.route), control: s(c.control), concurrency: n(c.concurrency), at: n(c.at), trace, results: c.results.filter(obj).map((r) => ({ ms: n(r.ms), status: n(r.status), queries: n(r.queries), dbMs: n(r.dbMs), hits: n(r.hits), misses: n(r.misses) })) }]
  })
  return { info: readInfo(x.info), recordedAt: n(x.recordedAt), traces: x.traces.map(readTrace).filter((t): t is RtTrace => !!t), captures }
}

export function summarise(t: RtTrace): Result {
  const db = t.spans.filter((x) => x.kind === 'db')
  const gets = t.spans.filter((x) => x.kind === 'cache' && x.name.startsWith('get'))
  return { ms: t.ms, status: t.status, queries: db.length, dbMs: db.reduce((a, x) => a + x.ms, 0), hits: gets.filter((x) => x.hit).length, misses: gets.filter((x) => x.hit === false).length }
}
export const pick = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] : null)
export function stats(r: Result[]) {
  const t = r.map((x) => x.ms).sort((a, b) => a - b)
  const mean = (f: (x: Result) => number) => (r.length ? r.reduce((a, x) => a + f(x), 0) / r.length : 0)
  const look = r.reduce((a, x) => a + x.hits + x.misses, 0)
  return { n: r.length, p50: pick(t, 0.5), p95: pick(t, 0.95), errors: mean((x) => (x.status >= 500 ? 1 : 0)), queries: mean((x) => x.queries), dbMs: mean((x) => x.dbMs), hitRate: look ? r.reduce((a, x) => a + x.hits, 0) / look : null }
}

export const routeOf = (p: Project, t: RtTrace): Route | undefined => p.routes.find((r) => r.runtime === t.view && (r.method === t.method || r.method === 'ANY'))
export const tracesOf = (r: Route, d: RuntimeData | null) => d?.traces.filter((t) => t.view === r.runtime && (r.method === t.method || r.method === 'ANY')) ?? []

export interface Group { span: RtSpan; count: number; ms: number; end: number }
/** Joins neighbouring spans with the same statement and origin, so 50 repeats read as one line. */
export function groups(t: RtTrace): Group[] {
  const out: Group[] = []
  const key = (x: RtSpan) => `${x.kind}|${x.name}|${x.caller?.file}:${x.caller?.line}`
  const at = new Map<string, Group>()
  for (const x of [...t.spans].sort((a, b) => a.start - b.start)) {
    const g = at.get(key(x))
    if (g) { g.count++; g.ms += x.ms; g.end = Math.max(g.end, x.start + x.ms) }
    else { const f = { span: x, count: 1, ms: x.ms, end: x.start + x.ms }; at.set(key(x), f); out.push(f) }
  }
  return out
}

export type Verdict =
  | { state: 'untested' }
  | { state: 'not repeated'; seen: number }
  | { state: 'verified'; trace: RtTrace; repeats: { sql: string; count: number; line?: number; file?: string }[]; total: number }
/** Only a recorded request can turn a suspicion into a fact. */
export function verdict(f: Finding, d: RuntimeData | null): Verdict | null {
  if (!f.check) return null
  const c = f.check
  // A finding in a loop is checked by the lines of its function: only queries sent from there count.
  const inside = (s: RtSpan) => !c.file || (s.caller?.file === c.file && s.caller.line >= (c.from ?? 0) && s.caller.line <= (c.to ?? Infinity))
  const seen = d?.traces.filter((t) => t.status < 400 && (c.views.includes(t.view) || (!!c.file && t.spans.some((s) => s.kind === 'db' && inside(s))))) ?? []
  if (!seen.length) return { state: 'untested' }
  let best: Extract<Verdict, { state: 'verified' }> | undefined
  for (const t of seen) {
    const rep = groups(t).filter((g) => g.span.kind === 'db' && g.count >= 5 && inside(g.span)).sort((a, b) => b.count - a.count)
    const total = t.spans.filter((x) => x.kind === 'db').length
    if (rep.length && (!best || total > best.total)) best = { state: 'verified', trace: t, total, repeats: rep.map((g) => ({ sql: g.span.name, count: g.count, line: g.span.caller?.line, file: g.span.caller?.file })) }
  }
  return best ?? { state: 'not repeated', seen: seen.length }
}

/** The configured database, cache or outside service an operation went to, if the code names it. */
export function infraOf(p: Project, x: RtSpan): Component | undefined {
  const infra = p.components.filter((c) => !c.file)
  if (x.kind === 'http') return infra.find((c) => c.kind === 'external' && c.label === x.system)
  const same = infra.filter((c) => c.kind === (x.kind === 'db' ? 'database' : 'cache'))
  return same.find((c) => c.label.toLowerCase() === x.system.toLowerCase()) ?? (same.length === 1 ? same[0] : undefined)
}

/** Infrastructure that a recording proves was in use, by component id. */
export function observed(p: Project, d: RuntimeData | null) {
  const out = new Map<string, { count: number; errors: number; ms: number }>()
  const links = new Map<string, number>()
  if (!d) return { nodes: out, links }
  const find = (x: RtSpan) => infraOf(p, x)
  const bump = (id: string, ms: number, bad: boolean) => { const o = out.get(id) ?? { count: 0, errors: 0, ms: 0 }; o.count++; o.ms += ms; if (bad) o.errors++; out.set(id, o) }
  for (const t of d.traces) {
    const r = routeOf(p, t)
    if (r) bump(r.loc.file, t.ms, t.status >= 500)
    for (const x of t.spans) {
      const c = find(x)
      if (!c) continue
      bump(c.id, x.ms, !!x.error)
      const from = x.caller && p.byId.get(x.caller.file)
      if (from) links.set(`${from.id}>${c.id}`, (links.get(`${from.id}>${c.id}`) ?? 0) + 1)
    }
  }
  return { nodes: out, links }
}
/** Lines of code that caused recorded operations. */
export function lineCosts(d: RuntimeData | null, file: string) {
  const out = new Map<number, { count: number; ms: number }>()
  for (const t of d?.traces ?? []) for (const x of t.spans) if (x.caller?.file === file) { const o = out.get(x.caller.line) ?? { count: 0, ms: 0 }; o.count++; o.ms += x.ms; out.set(x.caller.line, o) }
  return out
}

export class Agent {
  private last = 0
  constructor(public base: string) {}
  /** Counting starts again at zero when the project restarts. */
  rewind() { this.last = 0 }
  static address(text: string): string {
    let u: URL
    try { u = new URL(/^https?:/.test(text) ? text : `http://${text}`) } catch { throw new Error('Enter an address such as http://127.0.0.1:8000.') }
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) throw new Error('Only a project running on this computer can be connected, at 127.0.0.1 or localhost.')
    return u.origin
  }
  private async get(name: string, signal?: AbortSignal): Promise<unknown> {
    let r: Response
    try { r = await fetch(`${this.base}/__system_lab__/${name}`, { signal: signal ?? AbortSignal.timeout(8000), credentials: 'omit' }) }
    catch (e) { throw new Error('No answer. Check that the project is running with the agent added and that this page is allowed in SYSTEM_LAB_ORIGINS. The claude.ai preview cannot reach your computer at all, so use the GitHub Pages or local version for this.', { cause: e }) }
    if (r.status === 404) throw new Error('The project is running, but the agent is not. Add the middleware and check that DEBUG is on.')
    if (!r.ok) throw new Error(`The agent refused with status ${r.status}.`)
    return r.json()
  }
  async info() { return readInfo(await this.get('info')) }
  /** Requests recorded since the last call. */
  async poll(): Promise<RtTrace[]> {
    const x = await this.get(`traces?after=${this.last}`)
    const t = (obj(x) && Array.isArray(x.traces) ? x.traces : []).map(readTrace).filter((y): y is RtTrace => !!y)
    if (t.length) this.last = Math.max(...t.map((y) => y.n))
    return t
  }
  /** Sends a fixed number of GET requests to one path of the connected project. */
  async experiment(o: { name: string; path: string; route: string; control: string; requests: number; concurrency: number }, on: (x: number) => void, signal: AbortSignal): Promise<Capture> {
    const total = Math.min(200, Math.max(5, o.requests))
    const ids = new Set<string>()
    const collected: RtTrace[] = []
    const url = new URL(o.path, this.base)
    if (url.origin !== this.base) throw new Error('This path leaves the connected project.')
    const one = async () => {
      const r = await fetch(url, { headers: { 'X-System-Lab': o.control || 'run=1' }, signal, credentials: 'omit', redirect: 'error' })
      await r.arrayBuffer()
      const id = r.headers.get('X-System-Lab-Trace')
      return id
    }
    for (let i = 0; i < 3; i++) await one() // warm-up, not counted
    let left = total
    let sent = 0
    const work = async () => { while (left-- > 0) { const id = await one(); if (id) ids.add(id); on(++sent / total) } }
    await Promise.all(Array.from({ length: Math.min(8, Math.max(1, o.concurrency)) }, work))
    const x = await this.get('traces?after=0', signal)
    for (const y of obj(x) && Array.isArray(x.traces) ? x.traces : []) { const t = readTrace(y); if (t && ids.has(t.id)) collected.push(t) }
    if (!collected.length) throw new Error('The requests were sent, but the agent recorded none of them.')
    collected.sort((a, b) => a.ms - b.ms)
    return { id: `c${Date.now()}`, name: o.name, method: 'GET', path: o.path, route: o.route, control: o.control, concurrency: o.concurrency, at: Date.now() / 1000, results: collected.map(summarise), trace: collected[collected.length >> 1] }
  }
}
export type { Loc }

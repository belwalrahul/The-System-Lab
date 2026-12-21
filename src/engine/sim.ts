import { Breaker } from './breaker'
import { Clock } from './clock'
import { CONFIG_LABELS, MODEL, nodeName, nodesFor, rateAt } from './config'
import { exponential, jitter, percentile, rng, zipf } from './random'
import { Station, type FailReason } from './station'
import type {
  ActiveFault, BreakerState, Config, EventLevel, FaultSpec, Health, JobHop, LabEvent, NodeStat,
  Snapshot, Span, SpanStatus, Summary, Trace, Workload,
} from './types'

class Counter {
  n = 0
  bad = 0
  ms = 0
  add(ok: boolean, ms: number) {
    this.n++
    if (!ok) this.bad++
    this.ms += ms
  }
  clear() {
    this.n = this.bad = this.ms = 0
  }
}

/** One API process: CPU cores, a fixed set of request slots, and its own circuit breakers. */
class Api {
  up = true
  inPool = true
  misses = 0
  hits = 0
  extra = 0
  active = new Set<Attempt>()
  waiting: Attempt[] = []
  slotArea = 0
  lastChange = 0
  cpu: Station
  breakers: Record<string, Breaker>
  constructor(clock: Clock, public id: string, onBreaker: (dep: string, s: BreakerState, why: string) => void) {
    this.cpu = new Station(clock, MODEL.cpuCores)
    this.breakers = {
      db: new Breaker((s, w) => onBreaker('db', s, w)),
      'db-replica': new Breaker((s, w) => onBreaker('db-replica', s, w)),
    }
  }
}

/** One request being handled by one replica. live turns false if that replica dies. */
interface Attempt {
  live: boolean
  started: boolean
  run: () => void
  fail: (r: FailReason) => void
}

interface Req {
  trace: Trace
  done: boolean
  r: () => number
  key: number
  read: boolean
  tries: number
}

interface OrderJob {
  trace: Trace
  queuedAt: number
  dur: number
}

const sampleKey = zipf(MODEL.items, 0.95)
const TICK = 1000

export interface SimOptions {
  seed: number
  /** Used by ramps and spikes to know how long the run is. */
  durationS?: number
  /** Keep only this many seconds of history. */
  keepS?: number
}

/**
 * Discrete-event model of a small web system. Time is virtual, so a minute of traffic can be
 * computed in well under a second, and the same seed always produces the same run.
 */
export class Sim {
  clock = new Clock()
  snapshots: Snapshot[] = []
  events: LabEvent[] = []
  traces: Trace[] = []
  jobs: JobHop[] = []
  faults: ActiveFault[] = []

  private apis: Api[] = []
  private cacheNode: Station
  private cacheData = new Map<number, number>()
  private db: Station
  private dbReplica: Station
  private brokerUp = true
  private backlog: OrderJob[] = []
  private workers = new Map<string, Station>()
  private arrivals: () => number
  private counters = new Map<string, Counter>()
  private latencies: number[][] = []
  private finished: Trace[] = []
  private win = { offered: 0, ok: 0, failed: 0, hits: 0, misses: 0 }
  private health = new Map<string, Health>()
  private restoredAt = new Map<string, number>()
  private rr = 0
  private ids = 0
  private stopped = false
  private allLatencies: number[] = []
  private total = { ok: 0, failed: 0, hits: 0, misses: 0, retries: 0 }

  constructor(public config: Config, public workload: Workload, public opts: SimOptions) {
    this.config = { ...config }
    this.arrivals = rng(opts.seed)
    this.cacheNode = new Station(this.clock, 16)
    this.db = new Station(this.clock, config.dbPool, 2000)
    this.dbReplica = new Station(this.clock, config.dbPool, 2000)
    this.syncNodes()
    this.scheduleArrival()
    this.clock.after(MODEL.healthEvery / 2, () => this.healthCheck())
    this.clock.after(TICK, () => this.tick())
  }

  get now() {
    return this.clock.now
  }
  advance(ms: number) {
    this.clock.runUntil(this.clock.now + ms)
  }
  /** Stops new traffic; work already in the system still finishes. */
  stopTraffic() {
    this.stopped = true
  }

  // ---------------------------------------------------------------- configuration

  configure(next: Config) {
    const prev = this.config
    this.config = { ...next }
    for (const k of Object.keys(next) as (keyof Config)[])
      if (prev[k] !== next[k])
        this.event('info', this.nodeForSetting(k), 'config', `${CONFIG_LABELS[k]}: ${show(prev[k])} → ${show(next[k])}`)
    if (!next.queue && this.backlog.length) {
      this.event('warn', 'broker', 'config', `${this.backlog.length} queued orders were dropped with the queue`)
      this.backlog = []
    }
    if (prev.cache && !next.cache) this.cacheData.clear()
    if (prev.breaker && !next.breaker) for (const a of this.apis) for (const b of Object.values(a.breakers)) b.reset()
    this.db.cap = this.dbReplica.cap = next.dbPool
    this.db.pump()
    this.dbReplica.pump()
    this.syncNodes()
    for (const f of [...this.faults]) if (!nodesFor(next).includes(f.target)) this.clearFault(f.id)
    for (const a of this.apis) this.pumpSlots(a)
  }

  private nodeForSetting(k: keyof Config): string {
    if (k.startsWith('cache')) return 'cache'
    if (k === 'dbPool' || k === 'readReplica') return 'db'
    if (k === 'queue' || k === 'workers') return 'broker'
    return k === 'replicas' ? 'lb' : 'api-1'
  }

  private syncNodes() {
    const c = this.config
    while (this.apis.length < c.replicas) {
      const id = `api-${this.apis.length + 1}`
      this.apis.push(new Api(this.clock, id, (dep, s, why) => {
        const lvl: EventLevel = s === 'open' ? 'bad' : s === 'closed' ? 'good' : 'warn'
        this.event(lvl, id, 'breaker', `Circuit breaker ${s}: ${nodeName(id)} → ${nodeName(dep)} (${why})`)
      }))
    }
    // Removed replicas leave the pool at once and finish the requests they already hold.
    this.apis.length = Math.min(this.apis.length, c.replicas)
    const want = c.queue ? c.workers : 0
    for (let i = this.workers.size + 1; i <= want; i++) this.workers.set(`worker-${i}`, new Station(this.clock, MODEL.workerSlots))
    for (let i = this.workers.size; i > want; i--) this.workers.delete(`worker-${i}`)
    this.pumpWorkers()
  }

  // ---------------------------------------------------------------- faults

  inject(f: FaultSpec): number {
    const id = ++this.ids
    // A second fault of the same kind on the same node replaces the first.
    for (const x of [...this.faults]) if (x.target === f.target && x.kind === f.kind) this.clearFault(x.id)
    this.faults.push({ ...f, id, startedAt: this.now, endsAt: this.now + f.durationS * 1000 })
    this.event('bad', f.target, 'fault', faultText(f))
    this.applyFaults(f.target)
    this.clock.after(f.durationS * 1000, () => this.clearFault(id))
    return id
  }

  clearFault(id: number) {
    const f = this.faults.find((x) => x.id === id)
    if (!f) return
    this.faults = this.faults.filter((x) => x.id !== id)
    this.event('info', f.target, 'fault', `Fault removed: ${faultText(f)}`)
    this.applyFaults(f.target)
  }

  private applyFaults(target: string) {
    const on = this.faults.filter((f) => f.target === target)
    const up = !on.some((f) => f.kind === 'down')
    const extra = on.filter((f) => f.kind === 'latency').reduce((s, f) => s + f.amount, 0)
    const factor = on.filter((f) => f.kind === 'slow').reduce((s, f) => s * f.amount, 1)
    const paused = on.some((f) => f.kind === 'pause')
    if (target === 'broker') {
      if (up && !this.brokerUp) this.restoredAt.set(target, this.now)
      this.brokerUp = up
      return this.pumpWorkers()
    }
    const api = this.apis.find((a) => a.id === target)
    if (api) {
      api.extra = extra
      api.cpu.factor = factor
      if (api.up && !up) this.killApi(api)
      if (!api.up && up) this.restoredAt.set(target, this.now)
      api.up = up
      return
    }
    const s = target === 'cache' ? this.cacheNode : target === 'db' ? this.db : target === 'db-replica' ? this.dbReplica : this.workers.get(target)
    if (!s) return
    s.extra = extra
    s.factor = factor
    s.setPaused(paused)
    if (s.up !== up) {
      if (up) this.restoredAt.set(target, this.now)
      // Redis restarts empty, which is what makes a cache outage last longer than the outage.
      else if (target === 'cache') this.cacheData.clear()
      s.setUp(up)
    }
    this.pumpWorkers()
  }

  private killApi(api: Api) {
    api.up = false
    api.cpu.setUp(false)
    api.cpu.setUp(true)
    this.trackSlots(api)
    const lost = [...api.active, ...api.waiting]
    api.active.clear()
    api.waiting = []
    for (const b of Object.values(api.breakers)) b.reset()
    for (const a of lost) {
      a.live = false
      a.fail('reset')
    }
  }

  // ---------------------------------------------------------------- traffic

  private scheduleArrival() {
    const rate = Math.max(0.5, rateAt(this.workload, this.now / 1000, this.opts.durationS ?? 60))
    this.clock.after(exponential(this.arrivals, 1000 / rate), () => {
      if (this.stopped) return
      this.arrive()
      this.scheduleArrival()
    })
  }

  private arrive() {
    const n = ++this.ids
    const read = this.arrivals() < this.workload.reads
    const key = sampleKey(this.arrivals)
    // Each request owns its random stream, so two runs with one seed get the same requests
    // even when their configurations make them finish in a different order.
    const r = rng((this.opts.seed * 7919) ^ Math.floor(this.arrivals() * 4294967296))
    const trace: Trace = {
      id: `req-${n.toString(36).padStart(5, '0')}`,
      method: read ? 'GET' : 'POST', path: read ? `/items/${key}` : '/orders',
      start: this.now, end: -1, status: 0, cache: 'none', dbCalls: 0, retries: 0, spans: [],
      hops: [{ node: 'client', ok: true }],
    }
    const req: Req = { trace, done: false, r, key, read, tries: 0 }
    this.win.offered++
    this.clock.after(MODEL.clientTimeout, () => this.finish(req, 504, 'Client gave up waiting'))
    this.clock.after(jitter(r, MODEL.clientHop), () => {
      const s = this.span(req, 'lb', 'Choose a replica')
      trace.hops.push({ node: 'lb', ok: true })
      this.clock.after(jitter(r, MODEL.lb), () => {
        this.close(s, 'ok')
        this.route(req)
      })
    })
  }

  private route(req: Req, avoid?: string) {
    if (req.done) return
    const pool = this.apis.filter((a) => a.inPool && a.id !== avoid)
    const list = pool.length ? pool : this.apis.filter((a) => a.inPool)
    if (!list.length) {
      this.mark(req, 'lb', false)
      this.count('lb', false, 0)
      return this.finish(req, 503, 'No healthy API replica')
    }
    // Least connections, with round-robin deciding ties.
    this.rr++
    let best = list[this.rr % list.length]
    for (const a of list) if (a.active.size + a.waiting.length < best.active.size + best.waiting.length) best = a
    this.clock.after(jitter(req.r, MODEL.internalHop), () => this.handle(req, best))
  }

  private handle(req: Req, api: Api) {
    if (req.done) return
    const t = req.trace
    t.replica = api.id
    t.hops.push({ node: api.id, ok: true })
    const began = this.now
    const retryElsewhere = (reason: string, status: number) => {
      this.mark(req, api.id, false)
      this.count(api.id, false, this.now - began)
      // Only reads are retried after a broken connection: repeating a POST could order twice.
      const safe = req.read || reason === 'refused'
      if (safe && req.tries < this.config.retries && this.apis.length > 1) {
        req.tries++
        t.retries++
        this.total.retries++
        t.hops.push({ node: 'lb', ok: true })
        return this.route(req, api.id)
      }
      this.finish(req, status, reason === 'refused' ? `${nodeName(api.id)} refused the connection`
        : reason === 'reset' ? `${nodeName(api.id)} died while handling the request` : `${nodeName(api.id)} is full`)
    }
    if (!api.up) {
      this.close(this.span(req, api.id, 'Connect'), 'error', 'connection refused')
      return retryElsewhere('refused', 502)
    }
    const wait = this.span(req, api.id, 'Wait for a free slot')
    const a: Attempt = {
      live: true, started: false,
      run: () => {
        if (this.now - wait.start < 0.05) t.spans.splice(t.spans.indexOf(wait), 1)
        else this.close(wait, 'ok')
        // The client may already be gone, but the server only finds out when it replies.
        this.process(req, api, a, (status, error) => {
          this.release(api, a)
          this.count(api.id, status < 500, this.now - began)
          t.hops.push({ node: 'lb', ok: status < 500 })
          this.clock.after(jitter(req.r, MODEL.clientHop), () => this.finish(req, status, error))
        })
      },
      fail: (r) => {
        this.close(wait, 'error', r)
        retryElsewhere(r, r === 'overflow' ? 503 : 502)
      },
    }
    if (api.active.size < this.config.slots) this.start(api, a)
    else if (api.waiting.length >= MODEL.apiBacklog) a.fail('overflow')
    else api.waiting.push(a)
  }

  private trackSlots(api: Api) {
    api.slotArea += api.active.size * (this.now - api.lastChange)
    api.lastChange = this.now
  }
  private start(api: Api, a: Attempt) {
    this.trackSlots(api)
    a.started = true
    api.active.add(a)
    a.run()
  }
  private release(api: Api, a: Attempt) {
    this.trackSlots(api)
    api.active.delete(a)
    this.pumpSlots(api)
  }
  private pumpSlots(api: Api) {
    while (api.up && api.active.size < this.config.slots && api.waiting.length) this.start(api, api.waiting.shift()!)
  }

  // ---------------------------------------------------------------- inside one API replica

  private process(req: Req, api: Api, a: Attempt, reply: (status: number, error?: string) => void) {
    const { r } = req
    const cpu = (name: string, median: number, next: () => void) => {
      const s = this.span(req, api.id, name)
      api.cpu.submit({
        dur: jitter(r, median),
        onDone: () => {
          if (!a.live) return
          this.close(s, 'ok')
          next()
        },
        onFail: () => this.close(s, 'cut', 'process died'),
      })
    }
    const respond = (status: number, error?: string) => cpu('Build the response', MODEL.cpuAfter, () => {
      if (api.extra) this.clock.after(api.extra, () => a.live && reply(status, error))
      else reply(status, error)
    })

    cpu('Parse and authorise', MODEL.cpuBefore, () => {
      if (!req.read) {
        return this.query(req, api, a, 'INSERT order', MODEL.dbWrite, false, (ok, why) => {
          if (!ok) return respond(503, why)
          if (this.config.queue) this.publish(req, a, (sent) => (sent ? respond(202) : respond(503, 'Message broker is unavailable')))
          else {
            const s = this.span(req, api.id, 'Payment, email and stock')
            this.clock.after(jitter(r, MODEL.orderWork), () => {
              if (!a.live) return
              this.close(s, 'ok')
              respond(201)
            })
          }
        })
      }
      const fromDb = () => this.query(req, api, a, 'SELECT item', MODEL.dbRead, true, (ok, why) => {
        if (!ok) return respond(503, why)
        if (this.config.cache && this.cacheNode.up) this.cacheData.set(req.key, this.now + this.config.cacheTtlS * 1000)
        respond(200)
      })
      if (!this.config.cache) return fromDb()
      this.lookup(req, a, (hit) => (hit ? respond(200) : fromDb()))
    })
  }

  private lookup(req: Req, a: Attempt, next: (hit: boolean) => void) {
    const t = req.trace
    const s = this.span(req, 'cache', 'GET item')
    t.hops.push({ node: 'cache', ok: true })
    const began = this.now
    let settled = false
    const done = (status: SpanStatus, note?: string) => {
      if (settled) return
      settled = true
      const ok = status === 'hit' || status === 'miss'
      this.close(s, status, note)
      this.count('cache', ok, this.now - began)
      if (!ok) this.mark(req, 'cache', false)
      if (!a.live) return
      t.hops.push({ node: t.replica!, ok: true })
      if (ok) {
        t.cache = status
        this.win[status === 'hit' ? 'hits' : 'misses']++
        this.total[status === 'hit' ? 'hits' : 'misses']++
      } else t.cache = 'bypass'
      next(status === 'hit')
    }
    this.cacheNode.submit({
      dur: jitter(req.r, MODEL.cacheOp),
      onDone: () => {
        const exp = this.cacheData.get(req.key)
        done(exp !== undefined && exp > this.now ? 'hit' : 'miss')
      },
      onFail: () => done('error', 'connection refused'),
    })
    this.clock.after(this.config.timeoutMs, () => done('timeout', `no answer in ${this.config.timeoutMs} ms`))
  }

  /** One logical database call, including retries, backoff, breaker and replica choice. */
  private query(
    req: Req, api: Api, a: Attempt, name: string, median: number, read: boolean,
    cb: (ok: boolean, why?: string) => void, attempt = 0, avoid?: string,
  ) {
    if (!a.live) return
    const c = this.config
    const t = req.trace
    const targets = read && c.readReplica ? ['db', 'db-replica'] : ['db']
    const load = (id: string) => { const s = this.dbOf(id); return s.busy + s.waiting }
    targets.sort((x, y) => (x === avoid ? 1 : 0) - (y === avoid ? 1 : 0) || load(x) - load(y))
    const target = targets.find((id) => !c.breaker || api.breakers[id].allow(this.now, c.breakerOpenS * 1000))
    if (!target) {
      this.close(this.span(req, api.id, 'Skip the database'), 'error', 'circuit breaker is open')
      return cb(false, 'Circuit breaker is open')
    }
    const s = this.span(req, target, attempt ? `${name} (retry ${attempt})` : name)
    t.hops.push({ node: target, ok: true })
    t.dbCalls++
    const began = this.now
    let settled = false
    const settle = (ok: boolean, status: SpanStatus, note?: string) => {
      if (settled) return
      settled = true
      this.close(s, status, note)
      this.count(target, ok, this.now - began)
      if (!ok) this.mark(req, target, false)
      if (!a.live) return
      t.hops.push({ node: api.id, ok: true })
      if (c.breaker && this.config.breaker) api.breakers[target].record(ok, this.now, c.breakerThreshold)
      if (ok) return cb(true)
      if (attempt >= c.retries) return cb(false, status === 'timeout' ? 'Database call timed out' : 'Database is unreachable')
      t.retries++
      this.total.retries++
      const wait = c.backoff === 'none' ? 0 : c.backoff === 'fixed' ? 100 : req.r() * 50 * 2 ** (attempt + 1)
      this.clock.after(wait, () => this.query(req, api, a, name, median, read, cb, attempt + 1, target))
    }
    const cancel = this.dbOf(target).submit({
      dur: jitter(req.r, median),
      onStart: () => {
        const w = this.now - began
        if (w > 1) s.note = `waited ${Math.round(w)} ms for a connection`
      },
      onDone: () => settle(true, 'ok'),
      onFail: (why) => settle(false, 'error', why === 'overflow' ? 'too many waiting queries' : why === 'reset' ? 'connection dropped' : 'connection refused'),
    })
    this.clock.after(c.timeoutMs, () => {
      // A query that already started keeps running after its caller gives up. That wasted work
      // is what turns eager retries into a retry storm.
      if (!settled) cancel()
      settle(false, 'timeout', `no answer in ${c.timeoutMs} ms`)
    })
  }

  private dbOf(id: string) {
    return id === 'db' ? this.db : this.dbReplica
  }

  // ---------------------------------------------------------------- queue and workers

  private publish(req: Req, a: Attempt, next: (ok: boolean) => void) {
    const t = req.trace
    const s = this.span(req, 'broker', 'Publish order.created')
    const dur = jitter(req.r, MODEL.publish)
    t.hops.push({ node: 'broker', ok: true })
    this.clock.after(dur, () => {
      if (!a.live) return
      const ok = this.brokerUp
      this.close(s, ok ? 'ok' : 'error', ok ? undefined : 'connection refused')
      this.count('broker', ok, dur)
      if (!ok) this.mark(req, 'broker', false)
      t.hops.push({ node: t.replica!, ok: true })
      if (ok) {
        this.backlog.push({ trace: t, queuedAt: this.now, dur: jitter(req.r, MODEL.orderWork) })
        this.pumpWorkers()
      }
      next(ok)
    })
  }

  private pumpWorkers() {
    if (!this.brokerUp) return
    while (this.backlog.length) {
      // The least busy worker takes the next message.
      let next: [string, Station] | undefined
      for (const e of this.workers) if (e[1].up && !e[1].paused && e[1].busy < e[1].cap && (!next || e[1].busy < next[1].busy)) next = e
      if (!next) return
      const [id, w] = next
      const job = this.backlog.shift()!
      const start = this.now
      w.submit({
        dur: job.dur,
        onDone: () => {
          job.trace.job = { worker: id, queuedAt: job.queuedAt, start, end: this.now }
          this.jobs.push({ t: this.now, worker: id })
          this.count(id, true, this.now - start)
          // Runs after the station has freed this slot.
          this.clock.after(0, () => this.pumpWorkers())
        },
        onFail: () => {
          // Unacknowledged messages go back to the front of the queue.
          this.count(id, false, this.now - start)
          this.backlog.unshift(job)
        },
      })
    }
  }

  // ---------------------------------------------------------------- recording

  private span(req: Req, node: string, name: string): Span {
    const s: Span = { node, name, start: this.now, end: -1, status: 'ok' }
    if (!req.done) req.trace.spans.push(s)
    return s
  }
  private close(s: Span, status: SpanStatus, note?: string) {
    if (s.end >= 0) return
    s.end = this.now
    s.status = status
    if (note) s.note = note
  }
  /** Marks the latest hop to a node as failed. */
  private mark(req: Req, node: string, ok: boolean) {
    for (let i = req.trace.hops.length - 1; i >= 0; i--)
      if (req.trace.hops[i].node === node) { req.trace.hops[i].ok = ok; return }
  }
  private count(node: string, ok: boolean, ms: number) {
    let c = this.counters.get(node)
    if (!c) this.counters.set(node, (c = new Counter()))
    c.add(ok, ms)
  }

  private finish(req: Req, status: number, error?: string) {
    if (req.done) return
    req.done = true
    const t = req.trace
    t.end = this.now
    t.status = status
    t.error = error
    for (const s of t.spans) if (s.end < 0) { s.end = this.now; s.status = 'cut'; s.note = 'still running when the client left' }
    t.spans = t.spans.slice()
    t.hops = [...t.hops, { node: 'client', ok: status < 500 }]
    const ms = t.end - t.start
    if (status < 500) {
      this.win.ok++
      this.total.ok++
      this.current().push(ms)
      if (!this.opts.keepS) this.allLatencies.push(ms)
    } else {
      this.win.failed++
      this.total.failed++
    }
    this.count('client', status < 500, ms)
    if (status !== 503 || error !== 'No healthy API replica') this.count('lb', status < 500, ms)
    this.finished.push(t)
  }

  private current(): number[] {
    if (!this.latencies.length) this.latencies.push([])
    return this.latencies[this.latencies.length - 1]
  }

  event(level: EventLevel, node: string, type: LabEvent['type'], text: string) {
    this.events.push({ id: ++this.ids, t: this.now, level, node, type, text })
  }

  private healthCheck() {
    for (const a of this.apis) {
      if (a.up) { a.hits++; a.misses = 0 } else { a.misses++; a.hits = 0 }
      if (a.inPool && a.misses >= 2) {
        a.inPool = false
        this.event('warn', 'lb', 'routing', `${nodeName(a.id)} failed 2 health checks and left the pool`)
      } else if (!a.inPool && a.hits >= 2) {
        a.inPool = true
        this.event('good', 'lb', 'routing', `${nodeName(a.id)} passed 2 health checks and rejoined the pool`)
      }
    }
    this.clock.after(MODEL.healthEvery, () => this.healthCheck())
  }

  private judge(id: string, up: boolean, s: Omit<NodeStat, 'health'>, slow: boolean): Health {
    let h: Health = 'healthy'
    let why = ''
    if (!up) { h = 'down'; why = 'not responding' }
    else if (this.now - (this.restoredAt.get(id) ?? -1e9) < 3000) { h = 'recovering'; why = 'back up, warming' }
    else if (s.errors > 0.05 && s.rps >= 2) { h = 'degraded'; why = `${Math.round(s.errors * 100)}% of operations failing` }
    else if (slow) { h = 'degraded'; why = `slow, ${Math.round(s.ms)} ms per operation` }
    else if (s.util > 0.93 && !id.startsWith('worker-')) { h = 'degraded'; why = `at capacity, ${s.queue} waiting` }
    else if (id === 'broker' && s.queue > 100) { h = 'degraded'; why = `${s.queue} messages waiting` }
    const prev = this.health.get(id) ?? 'healthy'
    if (prev !== h) {
      this.health.set(id, h)
      const lvl: EventLevel = h === 'healthy' ? 'good' : h === 'down' ? 'bad' : h === 'recovering' ? 'info' : 'warn'
      this.event(lvl, id, 'health', `${nodeName(id)} is ${h}${why ? `: ${why}` : ''}`)
    }
    return h
  }

  private tick() {
    const nodes: Record<string, NodeStat> = {}
    const breakers: Record<string, BreakerState> = {}
    const put = (id: string, up: boolean, util: number, queue: number, slowMs: number) => {
      const c = this.counters.get(id) ?? new Counter()
      const s = { util, queue, rps: c.n, errors: c.n ? c.bad / c.n : 0, ms: c.n ? c.ms / c.n : 0 }
      nodes[id] = { ...s, health: this.judge(id, up, s, c.n > 0 && s.ms > slowMs) }
      c.clear()
    }
    const wanted = nodesFor(this.config)
    // Clients and the balancer pass on other nodes' failures, so those do not count as their own.
    for (const id of ['client', 'lb']) {
      const c = this.counters.get(id) ?? new Counter()
      const empty = id === 'lb' && !this.apis.some((a) => a.inPool)
      nodes[id] = { health: empty ? 'degraded' : 'healthy', util: 0, queue: 0, rps: c.n, errors: c.n ? c.bad / c.n : 0, ms: c.n ? c.ms / c.n : 0 }
      c.clear()
    }
    for (const a of this.apis) {
      this.trackSlots(a)
      const slots = Math.min(1, a.slotArea / (this.config.slots * TICK))
      a.slotArea = 0
      // A replica is as busy as its scarcest resource: CPU time or request slots.
      put(a.id, a.up, Math.max(slots, a.cpu.takeUtil(TICK)), a.waiting.length + a.cpu.waiting, this.config.queue ? 250 : 400)
      if (this.config.breaker) for (const d of ['db', 'db-replica']) if (wanted.includes(d)) breakers[`${a.id}>${d}`] = a.breakers[d].state
    }
    const cu = this.cacheNode.takeUtil(TICK)
    if (this.config.cache) put('cache', this.cacheNode.up, cu, this.cacheNode.waiting, 10)
    put('db', this.db.up, this.db.takeUtil(TICK), this.db.waiting, 120)
    const ru = this.dbReplica.takeUtil(TICK)
    if (this.config.readReplica) put('db-replica', this.dbReplica.up, ru, this.dbReplica.waiting, 120)
    for (const [id, w] of this.workers) {
      put(id, !w.paused && w.up, w.takeUtil(TICK), 0, 400)
    }
    if (this.config.queue) put('broker', this.brokerUp, Math.min(1, this.backlog.length / 500), this.backlog.length, Infinity)

    this.current()
    const recent = this.latencies.slice(-3).flat().sort((x, y) => x - y)
    const { offered, ok, failed, hits, misses } = this.win
    this.snapshots.push({
      t: this.now, offered, ok, failed,
      p50: percentile(recent, 0.5), p95: percentile(recent, 0.95), p99: percentile(recent, 0.99),
      errorRate: ok + failed ? failed / (ok + failed) : 0,
      hitRate: hits + misses ? hits / (hits + misses) : null,
      backlog: this.backlog.length, nodes, breakers, faults: this.faults.map((f) => ({ ...f })),
    })
    this.win = { offered: 0, ok: 0, failed: 0, hits: 0, misses: 0 }
    this.latencies.push([])
    if (this.latencies.length > 4) this.latencies.shift()
    this.keepTraces()
    this.trim()
    this.clock.after(TICK, () => this.tick())
  }

  /** Tail sampling: always keep some failures and the slowest, then fill up with ordinary ones. */
  private keepTraces() {
    const f = this.finished
    this.finished = []
    const keep = new Set<Trace>()
    const bad = f.filter((t) => t.status >= 500)
    for (let i = 0; i < Math.min(5, bad.length); i++) keep.add(bad[Math.floor((i * bad.length) / Math.min(5, bad.length))])
    for (const t of [...f].sort((a, b) => b.end - b.start - (a.end - a.start)).slice(0, 2)) keep.add(t)
    const n = Math.min(9, f.length)
    for (let i = 0; i < n; i++) keep.add(f[Math.floor((i * f.length) / n)])
    this.traces.push(...[...keep].sort((a, b) => a.end - b.end))
  }

  private trim() {
    if (!this.opts.keepS) return
    const from = this.now - this.opts.keepS * 1000
    const cut = <T>(a: T[], t: (x: T) => number) => {
      let i = 0
      while (i < a.length && t(a[i]) < from) i++
      if (i > 0) a.splice(0, i)
    }
    cut(this.snapshots, (s) => s.t)
    cut(this.events, (e) => e.t)
    cut(this.traces, (t) => t.end)
    cut(this.jobs, (j) => j.t)
  }

  summary(): Summary {
    const l = [...this.allLatencies].sort((a, b) => a - b)
    const s = this.snapshots
    const mean = (f: (x: Snapshot) => number) => (s.length ? s.reduce((a, x) => a + f(x), 0) / s.length : 0)
    const { ok, failed, hits, misses, retries } = this.total
    const apis = (x: Snapshot) => Object.entries(x.nodes).filter(([k]) => k.startsWith('api-')).map(([, v]) => v.util)
    return {
      requests: ok + failed, ok, failed,
      throughput: s.length ? ok / s.length : 0,
      p50: percentile(l, 0.5), p95: percentile(l, 0.95), p99: percentile(l, 0.99),
      errorRate: ok + failed ? failed / (ok + failed) : 0,
      hitRate: hits + misses ? hits / (hits + misses) : null,
      peakBacklog: s.reduce((m, x) => Math.max(m, x.backlog), 0),
      apiUtil: mean((x) => { const u = apis(x); return u.length ? u.reduce((a, b) => a + b, 0) / u.length : 0 }),
      dbUtil: mean((x) => x.nodes.db?.util ?? 0),
      retries,
    }
  }
}

const show = (v: unknown) => (v === true ? 'on' : v === false ? 'off' : String(v))

export function faultText(f: FaultSpec): string {
  const n = nodeName(f.target)
  if (f.kind === 'down') return f.target === 'db' ? `${n} unreachable` : `${n} taken offline`
  if (f.kind === 'latency') return `${n} +${f.amount} ms latency`
  if (f.kind === 'slow') return `${n} running ${f.amount}× slower`
  return `${n} paused`
}

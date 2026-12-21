import { CONFIG_LABELS } from './config'
import { faultText } from './sim'
import type { Config, Run, Snapshot } from './types'

export interface Recovery {
  faultAt: number
  detectedAt: number | null
  clearedAt: number
  recoveredAt: number | null
  peakErrors: number
  peakP95: number | null
}
export interface Finding {
  text: string
  /** Moments in the recording that show it. */
  at: number[]
}
export interface Hypothesis {
  text: string
  because: string
  test: string
}

const pct = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`
const ms = (x: number | null) => (x === null ? 'no successful responses' : x >= 1000 ? `${(x / 1000).toFixed(2)} s` : `${Math.round(x)} ms`)
export const clock = (t: number) => {
  const s = Math.max(0, Math.round(t / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export function configDiff(a: Config, b: Config) {
  const show = (v: unknown) => (v === true ? 'on' : v === false ? 'off' : String(v))
  return (Object.keys(CONFIG_LABELS) as (keyof Config)[])
    .filter((k) => a[k] !== b[k])
    .map((k) => ({ key: k, label: CONFIG_LABELS[k], from: show(a[k]), to: show(b[k]) }))
}

export function recovery(run: Run): Recovery | null {
  const { faults } = run.spec
  if (!faults.length) return null
  const faultAt = Math.min(...faults.map((f) => f.atS)) * 1000
  const clearedAt = Math.min(run.spec.durationS, Math.max(...faults.map((f) => f.atS + f.durationS))) * 1000
  const before = run.snapshots.filter((s) => s.t > faultAt - 6000 && s.t <= faultAt)
  const base = Math.max(1, ...before.map((s) => s.p95 ?? 0))
  const fine = (s: Snapshot) => s.errorRate < 0.01 && s.p95 !== null && s.p95 <= base * 1.5 + 10 && s.backlog < 100
  const during = run.snapshots.filter((s) => s.t > faultAt && s.t <= clearedAt)
  const after = run.snapshots.filter((s) => s.t >= clearedAt)
  let recoveredAt: number | null = null
  for (let i = 0; i + 2 < after.length; i++)
    if (fine(after[i]) && fine(after[i + 1]) && fine(after[i + 2])) { recoveredAt = after[i].t; break }
  const sign = run.events.find((e) => e.t >= faultAt && (e.type === 'health' || e.type === 'breaker' || e.type === 'routing') && e.level !== 'good')
  const p = during.map((s) => s.p95).filter((x): x is number => x !== null)
  return {
    faultAt, clearedAt, recoveredAt, detectedAt: sign?.t ?? null,
    peakErrors: Math.max(0, ...during.map((s) => s.errorRate)), peakP95: p.length ? Math.max(...p) : null,
  }
}

/** Statements that are read directly from the recording. */
export function observations(run: Run): Finding[] {
  const out: Finding[] = []
  const s = run.snapshots.slice(2)
  if (!s.length) return out
  const worst = s.reduce((a, b) => (b.errorRate > a.errorRate ? b : a))
  if (worst.errorRate > 0.005) out.push({ text: `Errors peaked at ${pct(worst.errorRate)} of requests.`, at: [worst.t] })
  const slow = s.reduce((a, b) => ((b.p95 ?? 0) > (a.p95 ?? 0) ? b : a))
  if (slow.p95 !== null) out.push({ text: `p95 latency peaked at ${ms(slow.p95)}.`, at: [slow.t] })
  const opened = run.events.filter((e) => e.type === 'breaker' && e.level === 'bad')
  if (opened.length) out.push({ text: `Circuit breakers opened ${opened.length} time${opened.length > 1 ? 's' : ''}.`, at: [opened[0].t] })
  const out1 = run.events.find((e) => e.type === 'routing' && e.level === 'warn')
  if (out1) out.push({ text: `${out1.text}.`, at: [out1.t] })
  if (run.summary.retries) out.push({ text: `${run.summary.retries.toLocaleString('en')} retries were sent on top of ${run.summary.requests.toLocaleString('en')} requests.`, at: [] })
  const q = s.reduce((a, b) => (b.backlog > a.backlog ? b : a))
  if (q.backlog > 50) out.push({ text: `The message backlog reached ${q.backlog.toLocaleString('en')}.`, at: [q.t] })
  const db = s.reduce((a, b) => ((b.nodes.db?.queue ?? 0) > (a.nodes.db?.queue ?? 0) ? b : a))
  if ((db.nodes.db?.queue ?? 0) > 5) out.push({ text: `Up to ${db.nodes.db.queue} queries were waiting for a PostgreSQL connection.`, at: [db.t] })
  if (run.summary.hitRate !== null) out.push({ text: `The cache answered ${pct(run.summary.hitRate, 0)} of lookups.`, at: [] })
  return out
}

/** Explanations the recording is consistent with. Each one comes with a run that could disprove it. */
export function hypotheses(run: Run): Hypothesis[] {
  const c = run.spec.config
  const s = run.snapshots.slice(2)
  const peak = (f: (x: Snapshot) => number) => Math.max(0, ...s.map(f))
  const out: Hypothesis[] = []
  const apiUtil = peak((x) => Math.max(0, ...Object.entries(x.nodes).filter(([k]) => k.startsWith('api-')).map(([, v]) => v.util)))
  const dbQueue = peak((x) => x.nodes.db?.queue ?? 0)
  const bad = run.summary.errorRate > 0.005
  if (dbQueue > 20) out.push({
    text: 'The database connection pool is the bottleneck.',
    because: `${dbQueue} queries were queued for ${c.dbPool} connections.`,
    test: 'Double the database connections and change nothing else. The queue should disappear.',
  })
  if (apiUtil > 0.93) out.push({
    text: 'The API replicas ran out of capacity.',
    because: `A replica reached ${pct(apiUtil, 0)} utilisation.`,
    test: 'Add one replica. If p95 barely moves, replicas were only waiting on something slower.',
  })
  if (run.summary.retries > run.summary.requests * 0.15) out.push({
    text: 'Retries made the failure worse.',
    because: `There was one retry for every ${(run.summary.requests / run.summary.retries).toFixed(1)} requests.`,
    test: 'Repeat with 0 retries. Fewer database calls and similar errors would confirm it.',
  })
  if (run.spec.faults.some((f) => f.target === 'cache')) out.push({
    text: 'Losing the cache moved its whole load to the database.',
    because: 'The fault targeted Redis, and it restarts empty.',
    test: 'Repeat with the cache switched off and no fault. The two runs should look alike.',
  })
  if (run.summary.peakBacklog > 100) out.push({
    text: 'Workers cannot keep up with incoming orders.',
    because: `The backlog reached ${run.summary.peakBacklog.toLocaleString('en')} messages with ${c.workers} worker${c.workers > 1 ? 's' : ''}.`,
    test: 'Add workers until the backlog stays flat at the same traffic.',
  })
  if (bad && !c.readReplica && run.spec.faults.some((f) => f.target === 'db' && f.kind === 'down')) out.push({
    text: c.cache ? 'Only cached reads survived the database outage.' : 'Every request depends on the one database.',
    because: 'PostgreSQL had no replica, and orders always write to it.',
    test: 'Repeat with a read replica. Failed reads should mostly disappear, but orders should still fail.',
  })
  if (bad && !c.breaker && run.spec.faults.some((f) => f.target.startsWith('db'))) out.push({
    text: 'Requests waited on a database that could not answer.',
    because: 'The circuit breaker was off, so every request still tried the call.',
    test: 'Turn the breaker on. Errors stay, but they should become fast.',
  })
  if (bad && run.spec.faults.some((f) => f.target === 'db' && (f.kind === 'slow' || f.kind === 'latency'))) out.push({
    text: 'Database calls took longer than the API was willing to wait.',
    because: `Each call is abandoned after ${c.timeoutMs} ms, and the fault made queries slower.`,
    test: 'Raise the call timeout. Errors should turn into slow successes, until the connections run out.',
  })
  if (bad && c.replicas === 1 && run.spec.faults.some((f) => f.target === 'api-1')) out.push({
    text: 'The single API replica is a single point of failure.',
    because: 'There was nowhere else to send traffic when it stopped.',
    test: 'Repeat with 2 replicas.',
  })
  return out
}

export function headline(a: Run, b: Run): string {
  const [A, B] = [a, b].map((r) => `“${r.spec.name}”`)
  const x = a.summary
  const y = b.summary
  const de = y.errorRate - x.errorRate
  if (Math.abs(de) > 0.005) return `${B} failed ${pct(y.errorRate)} of requests, against ${pct(x.errorRate)} for ${A}`
  if (x.p95 !== null && y.p95 !== null) {
    const r = y.p95 / x.p95
    if (r > 1.1) return `${B} was slower: p95 rose from ${ms(x.p95)} to ${ms(y.p95)}`
    if (r < 0.9) return `${B} was faster: p95 fell from ${ms(x.p95)} to ${ms(y.p95)}`
  }
  return `${B} and ${A} performed about the same`
}

export interface Row { label: string; a: string; b: string; change: string; better: boolean | null }
export function compare(a: Run, b: Run): Row[] {
  const x = a.summary
  const y = b.summary
  const row = (label: string, p: number | null, q: number | null, f: (n: number) => string, lowerBetter: boolean | null, points = 0): Row => {
    const na = (n: number | null) => (n === null ? '–' : f(n))
    if (p === null || q === null) return { label, a: na(p), b: na(q), change: '–', better: null }
    const d = q - p
    const small = points ? Math.abs(d) < points : Math.abs(d) <= Math.abs(p) * 0.02
    const change = small ? 'same' : points ? `${d > 0 ? '+' : '−'}${Math.abs(d * 100).toFixed(1)} pts`
      : p === 0 ? `+${f(d)}` : q / p >= 3 ? `${(q / p).toFixed(q / p < 10 ? 1 : 0)}× higher` : `${d > 0 ? '+' : '−'}${Math.abs((d / p) * 100).toFixed(0)}%`
    return { label, a: na(p), b: na(q), change, better: small || lowerBetter === null ? null : lowerBetter ? d < 0 : d > 0 }
  }
  const n = (v: number) => Math.round(v).toLocaleString('en')
  return [
    row('Successful responses per second', x.throughput, y.throughput, n, false),
    row('Error rate', x.errorRate, y.errorRate, (v) => pct(v, 2), true, 0.0005),
    row('Median latency', x.p50, y.p50, ms, true),
    row('p95 latency', x.p95, y.p95, ms, true),
    row('p99 latency', x.p99, y.p99, ms, true),
    row('Cache hit rate', x.hitRate, y.hitRate, (v) => pct(v, 0), false, 0.01),
    row('API utilisation', x.apiUtil, y.apiUtil, (v) => pct(v, 0), null, 0.01),
    row('Database utilisation', x.dbUtil, y.dbUtil, (v) => pct(v, 0), null, 0.01),
    row('Retries', x.retries, y.retries, n, true),
    row('Peak message backlog', x.peakBacklog, y.peakBacklog, n, true),
  ]
}

export function toMarkdown(a: Run, b: Run): string {
  const w = (r: Run) => `${r.spec.workload.rps} req/s ${r.spec.workload.shape}, ${Math.round(r.spec.workload.reads * 100)}% reads, ${r.spec.durationS} s, seed ${r.spec.seed}`
  const diff = configDiff(a.spec.config, b.spec.config)
  const L: string[] = [
    `# ${headline(a, b)}`, '', '_Simulated results from The System Lab._', '',
    `- **${a.spec.name}:** ${w(a)}`, `- **${b.spec.name}:** ${w(b)}`, '',
    '## Results', '', `| Metric | ${a.spec.name} | ${b.spec.name} | Change |`, '|---|---:|---:|---:|',
    ...compare(a, b).map((r) => `| ${r.label} | ${r.a} | ${r.b} | ${r.change} |`), '',
    '## What was different', '',
    ...(diff.length ? diff.map((d) => `- ${d.label}: ${d.from} → ${d.to}`) : ['- Same configuration']),
  ]
  for (const r of [a, b]) for (const f of r.spec.faults) L.push(`- ${r.spec.name}: ${faultText(f)} from ${clock(f.atS * 1000)} for ${f.durationS} s`)
  for (const r of [a, b]) {
    const rec = recovery(r)
    L.push('', `## ${r.spec.name}: observed`, '', ...observations(r).map((o) => `- ${o.text}${o.at.length ? ` (${o.at.map(clock).join(', ')})` : ''}`))
    if (rec) L.push(`- ${rec.recoveredAt === null ? 'It had not recovered by the end of the run.' : `It was back to normal ${((rec.recoveredAt - rec.clearedAt) / 1000).toFixed(0)} s after the fault ended.`}`)
    const h = hypotheses(r)
    if (h.length) L.push('', `## ${r.spec.name}: hypotheses, not yet proven`, '', ...h.map((x) => `- **${x.text}** ${x.because} _To test:_ ${x.test}`))
    const ev = r.events.filter((e) => e.type !== 'config')
    L.push('', `## ${r.spec.name}: timeline`, '', ...ev.slice(0, 60).map((e) => `- ${clock(e.t)} ${e.text}`))
    if (ev.length > 60) L.push(`- …and ${ev.length - 60} more events`)
  }
  return L.join('\n') + '\n'
}

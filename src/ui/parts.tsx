import type { ReactNode } from 'react'
import { CONFIG_LABELS, LIMITS, nodeName } from '../engine/config'
import type { Config, Health, LabEvent, NodeStat, Recording, Snapshot, Workload } from '../engine/types'
import { Spark } from './Chart'
import { clock, ms, num, pct } from './format'
import { Icon } from './icons'
import { HEALTH_WORD } from './Topology'

export function Head({ title, children, side }: { title: string; children: ReactNode; side?: ReactNode }) {
  return <header className="head"><div><h1>{title}</h1><p>{children}</p></div>{side && <div className="side">{side}</div>}</header>
}
export function Panel({ title, side, children, className = '' }: { title?: string; side?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={`panel ${className}`}>{(title || side) && <div className="ph">{title && <h2>{title}</h2>}{side}</div>}{children}</section>
}
export function Badge({ health }: { health: Health }) {
  return <span className={`badge ${health}`}>{HEALTH_WORD[health]}</span>
}
export function Seg<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: { v: T; l: string }[]; onChange: (v: T) => void }) {
  return <div className="seg" role="group" aria-label={label}>{options.map((o) => <button key={o.v} type="button" aria-pressed={o.v === value} onClick={() => onChange(o.v)}>{o.l}</button>)}</div>
}

/** The five numbers that answer "is it healthy?", with the last minute behind each. */
export function Vitals({ rec, at }: { rec: Recording; at?: number }) {
  const all = rec.snapshots
  let end = all.length
  if (at !== undefined) { end = all.findIndex((s) => s.t > at); if (end < 0) end = all.length }
  const s = all.slice(Math.max(0, end - 60), Math.max(1, end))
  const n = s[s.length - 1]
  if (!n) return null
  const p95 = n.p95 ?? 0
  const cells: [string, string, (number | null)[], string, number?][] = [
    ['Throughput', `${num(n.ok)} req/s`, s.map((x) => x.ok), ''],
    ['p95 latency', ms(n.p95), s.map((x) => x.p95), p95 > 1000 ? 'bad' : p95 > 250 ? 'warn' : ''],
    ['Error rate', pct(n.errorRate, 1), s.map((x) => x.errorRate), n.errorRate > 0.05 ? 'bad' : n.errorRate > 0.01 ? 'warn' : '', Math.max(0.05, ...s.map((x) => x.errorRate * 1.1))],
    ['Cache hits', pct(n.hitRate), s.map((x) => x.hitRate), '', 1],
    ['Messages waiting', num(n.backlog), s.map((x) => x.backlog), n.backlog > 100 ? 'warn' : '', Math.max(20, ...s.map((x) => x.backlog * 1.1))],
  ]
  return (
    <dl className="vitals">
      {cells.map(([l, v, d, c, max]) => <div key={l} className={c}><dt>{l}</dt><dd>{v}</dd><Spark values={d} max={max} /></div>)}
    </dl>
  )
}

export function NodeDetails({ id, snapshot, config }: { id: string; snapshot?: Snapshot; config: Config }) {
  const n: NodeStat | undefined = snapshot?.nodes[id]
  if (!n || !snapshot) return <p className="quiet">Not part of the system at this moment.</p>
  const rows: [string, string][] = []
  if (id === 'client') rows.push(['Sending', `${num(snapshot.offered)} req/s`], ['Errors seen', pct(n.errors, 1)], ['p50 / p99', `${ms(snapshot.p50)} / ${ms(snapshot.p99)}`])
  else {
    rows.push([id === 'broker' ? 'Published' : 'Handling', `${num(n.rps)} per second`])
    if (id !== 'broker') rows.push(['Average time', ms(n.ms)])
    rows.push(['Failing', pct(n.errors, 1)])
    if (id === 'broker') rows.push(['Waiting', `${num(n.queue)} messages`])
    else if (id !== 'lb') rows.push(['Capacity in use', pct(n.util)], ['Waiting', num(n.queue)])
  }
  if (id.startsWith('api-')) rows.push(['Request slots', String(config.slots)])
  if (id === 'cache') rows.push(['Hit rate', pct(snapshot.hitRate)], ['Expires after', `${config.cacheTtlS} s`])
  if (id.startsWith('db')) rows.push(['Connections', String(config.dbPool)])
  if (id === 'lb') rows.push(['Picks by', 'fewest open requests'])
  const breakers = Object.entries(snapshot.breakers).filter(([k]) => k.split('>').includes(id))
  return (
    <>
      <div className="nd"><h3>{nodeName(id)}</h3><Badge health={n.health} /></div>
      <p className="quiet">{ROLE[id.replace(/-\d+$/, '')]}</p>
      <dl className="rows">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
        {breakers.map(([k, v]) => { const [a, b] = k.split('>'); return <div key={k}><dt>Breaker, {nodeName(a)} → {nodeName(b)}</dt><dd className={v === 'open' ? 'bad' : v === 'half-open' ? 'warn' : 'good'}>{v}</dd></div> })}
      </dl>
    </>
  )
}
const ROLE: Record<string, string> = {
  client: 'People using the shop. They give up after 3 seconds.',
  lb: 'Spreads requests over the replicas that pass health checks.',
  api: 'Runs the application code and holds a slot for each open request.',
  cache: 'Keeps recently read items in memory. Restarts empty.',
  db: 'The source of truth. Every write lands here.',
  'db-replica': 'A read-only copy that shares the read load.',
  broker: 'Holds order messages until a worker takes them.',
  worker: 'Handles payment, email and stock after the customer has an answer.',
}

export function Events({ events, now, onPick, limit = 60, empty = 'Nothing has happened yet.' }: { events: LabEvent[]; now?: number; onPick?: (e: LabEvent) => void; limit?: number; empty?: string }) {
  if (!events.length) return <p className="quiet">{empty}</p>
  return (
    <ol className="events">
      {events.slice(0, limit).map((e) => {
        const body = <><time>{clock(e.t)}</time><i className={e.level} /><span>{e.text}</span></>
        return <li key={e.id} className={now !== undefined && e.t > now ? 'later' : ''}>{onPick ? <button type="button" onClick={() => onPick(e)}>{body}</button> : <div>{body}</div>}</li>
      })}
    </ol>
  )
}

const GROUPS: { name: string; keys: (keyof Config)[]; nodes: string[] }[] = [
  { name: 'API servers', keys: ['replicas', 'slots'], nodes: ['lb', 'api'] },
  { name: 'Cache', keys: ['cache', 'cacheTtlS'], nodes: ['cache'] },
  { name: 'Database', keys: ['dbPool', 'readReplica'], nodes: ['db', 'db-replica'] },
  { name: 'Background work', keys: ['queue', 'workers'], nodes: ['broker', 'worker'] },
  { name: 'Failure handling', keys: ['timeoutMs', 'retries', 'backoff', 'breaker', 'breakerThreshold', 'breakerOpenS'], nodes: ['api', 'db', 'db-replica'] },
]
const NEEDS: Partial<Record<keyof Config, (c: Config) => boolean>> = {
  cacheTtlS: (c) => c.cache, workers: (c) => c.queue, backoff: (c) => c.retries > 0, breakerThreshold: (c) => c.breaker, breakerOpenS: (c) => c.breaker,
}

export function ConfigForm({ id, value, onChange, base, focus }: { id: string; value: Config; onChange: (c: Config) => void; base?: Config; focus?: string | null }) {
  const set = <K extends keyof Config>(k: K, v: Config[K]) => onChange({ ...value, [k]: v })
  const kind = focus?.replace(/-\d+$/, '')
  const groups = kind && kind !== 'client' ? GROUPS.filter((g) => g.nodes.includes(kind)) : GROUPS
  return (
    <div className="config">
      {groups.map((g) => (
        <fieldset key={g.name}>
          <legend>{g.name}</legend>
          {g.keys.map((k) => {
            const v = value[k]
            const off = NEEDS[k] ? !NEEDS[k]!(value) : false
            const changed = base && base[k] !== v
            const lim = LIMITS[k]
            const fid = `${id}-${k}`
            return (
              <div key={k} className={`field${off ? ' off' : ''}${changed ? ' changed' : ''}`}>
                <label htmlFor={fid}>{CONFIG_LABELS[k]}</label>
                {typeof v === 'boolean' ? <input id={fid} type="checkbox" className="switch" role="switch" checked={v} onChange={(e) => set(k, e.target.checked as never)} />
                  : k === 'backoff' ? <select id={fid} value={v} disabled={off} onChange={(e) => set(k, e.target.value as never)}><option value="none">None</option><option value="fixed">Fixed</option><option value="exponential">Exponential</option></select>
                  : lim && <Stepper id={fid} label={CONFIG_LABELS[k]} value={v as number} min={lim[0]} max={lim[1]} step={lim[2]} disabled={off} onChange={(n) => set(k, n as never)} />}
              </div>
            )
          })}
        </fieldset>
      ))}
    </div>
  )
}

function Stepper({ id, label, value, min, max, step, disabled, onChange }: { id: string; label: string; value: number; min: number; max: number; step: number; disabled: boolean; onChange: (n: number) => void }) {
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)))
  return (
    <span className="step">
      <button type="button" aria-label={`Decrease ${label}`} disabled={disabled || value <= min} onClick={() => onChange(clamp(value - step))}><Icon name="minus" size={14} /></button>
      {/* The key resets the box when the value changes from outside, so half-typed numbers are allowed. */}
      <input key={value} id={id} type="number" inputMode="numeric" defaultValue={value} min={min} max={max} step={step} disabled={disabled}
        onBlur={(e) => { const n = Number(e.target.value); if (e.target.value === '' || !Number.isFinite(n)) e.target.value = String(value); else { e.target.value = String(clamp(n)); if (clamp(n) !== value) onChange(clamp(n)) } }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }} />
      <button type="button" aria-label={`Increase ${label}`} disabled={disabled || value >= max} onClick={() => onChange(clamp(value + step))}><Icon name="plus" size={14} /></button>
    </span>
  )
}

export function Slider({ id, label, value, min, max, step = 1, show, onChange }: { id: string; label: string; value: number; min: number; max: number; step?: number; show: string; onChange: (n: number) => void }) {
  return (
    <div className="slider"><label htmlFor={id}>{label}</label><output htmlFor={id}>{show}</output>
      <input id={id} type="range" min={min} max={max} step={step} value={value} style={{ '--f': `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} aria-valuetext={show} />
    </div>
  )
}

export const MIXES = [{ v: 0.95, l: 'Read-heavy' }, { v: 0.8, l: 'Mixed' }, { v: 0.3, l: 'Order rush' }]
export function WorkloadForm({ id, value, onChange, shapes = true }: { id: string; value: Workload; onChange: (w: Workload) => void; shapes?: boolean }) {
  return (
    <div className="stackv">
      <Slider id={`${id}-rps`} label={shapes && value.shape !== 'steady' ? 'Peak requests per second' : 'Requests per second'} min={10} max={1000} step={10} value={value.rps} show={`${value.rps} req/s`} onChange={(rps) => onChange({ ...value, rps })} />
      <Slider id={`${id}-reads`} label="Reads and orders" min={0} max={100} step={5} value={Math.round(value.reads * 100)} show={`${Math.round(value.reads * 100)}% reads`} onChange={(r) => onChange({ ...value, reads: r / 100 })} />
      <Seg label="Workload mix" value={value.reads} options={MIXES} onChange={(reads) => onChange({ ...value, reads })} />
      {shapes && <Seg label="Traffic shape" value={value.shape} options={[{ v: 'steady', l: 'Steady' }, { v: 'ramp', l: 'Ramp' }, { v: 'spike', l: 'Spike' }, { v: 'wave', l: 'Wave' }]} onChange={(shape) => onChange({ ...value, shape })} />}
    </div>
  )
}

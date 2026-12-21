import { useEffect, useMemo, useRef, useState } from 'react'
import { edgesFor, nodeName } from '../engine/config'
import type { Health, Recording, Snapshot, Trace } from '../engine/types'
import { iconPath } from './icons'
import { ms, num } from './format'

type Pt = { x: number; y: number }
interface Layout { w: number; h: number; nw: number; nh: number; at: Record<string, Pt>; tall: boolean }

/** Columns follow the request: clients, balancer, APIs, what the APIs call, then workers. */
function layout(ids: string[], tall: boolean): Layout {
  const pick = (p: string) => ids.filter((n) => n.startsWith(p))
  const cols = [['client'], ['lb'], pick('api-'), ids.filter((n) => ['cache', 'db', 'db-replica', 'broker'].includes(n)), pick('worker-')].filter((c) => c.length)
  const w = tall ? 420 : 920
  const h = tall ? 640 : 520
  const across = tall ? w : h
  const along = tall ? h : w
  const most = Math.max(...cols.map((c) => c.length))
  const nw = tall ? Math.min(118, w / Math.max(3, most) - 8) : 136
  const nh = tall ? 62 : 60
  const pad = (tall ? nh : nw) / 2 + 12
  const at: Record<string, Pt> = {}
  cols.forEach((col, i) => {
    const a = pad + (i * (along - 2 * pad)) / (cols.length - 1)
    col.forEach((id, j) => {
      const b = (across * (j + 0.5)) / col.length
      at[id] = tall ? { x: b, y: a } : { x: a, y: b }
    })
  })
  // Workers sit level with the broker that feeds them.
  const ws = pick('worker-')
  if (!tall && ws.length && ws.length < 4 && at.broker) {
    const gap = nh + 14
    const top = Math.min(at.broker.y - ((ws.length - 1) * gap) / 2, h - 10 - nh / 2 - (ws.length - 1) * gap)
    ws.forEach((id, j) => (at[id].y = top + j * gap))
  }
  return { w, h, nw, nh, at, tall }
}

function curve(a: Pt, b: Pt, l: Layout): [Pt, Pt, Pt, Pt] {
  const sameLine = l.tall ? Math.abs(a.y - b.y) < 2 : Math.abs(a.x - b.x) < 2
  if (sameLine) return [a, a, b, b]
  if (l.tall) { const m = (a.y + b.y) / 2; return [a, { x: a.x, y: m }, { x: b.x, y: m }, b] }
  const m = (a.x + b.x) / 2
  return [a, { x: m, y: a.y }, { x: m, y: b.y }, b]
}
const path = ([a, b, c, d]: Pt[]) => `M${a.x} ${a.y}C${b.x} ${b.y} ${c.x} ${c.y} ${d.x} ${d.y}`
const point = ([a, b, c, d]: Pt[], t: number): Pt => {
  const u = 1 - t
  const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return { x: k[0] * a.x + k[1] * b.x + k[2] * c.x + k[3] * d.x, y: k[0] * a.y + k[1] * b.y + k[2] * c.y + k[3] * d.y }
}

export const HEALTH_WORD: Record<Health, string> = { healthy: 'Healthy', degraded: 'Degraded', down: 'Down', recovering: 'Recovering' }
const POOL = 70
const HOP_MS = 300

interface Dot { hops: { node: string; ok: boolean }[]; born: number; job: boolean }

export interface TopologyProps {
  nodes: string[]
  snapshot?: Snapshot
  selected?: string | null
  onSelect?: (id: string) => void
  /** Draws one request's route and dims everything else. */
  trace?: Trace | null
  /** Moving dots are recorded requests near this clock, so live view and replay share one path. */
  traffic?: { rec: () => Recording; now: () => number }
  label: string
}

export function Topology({ nodes, snapshot, selected, onSelect, trace, traffic, label }: TopologyProps) {
  const box = useRef<HTMLDivElement>(null)
  const dotsRef = useRef<SVGGElement>(null)
  const [tall, setTall] = useState(false)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setTall(e.contentRect.width < 560))
    ro.observe(box.current!)
    return () => ro.disconnect()
  }, [])
  const key = nodes.join()
  const l = useMemo(() => layout(key.split(','), tall), [key, tall])
  const edges = useMemo(() => edgesFor(key.split(',')), [key])

  const route = useMemo(() => {
    if (!trace) return null
    const on = new Map<string, boolean>()
    for (let i = 1; i < trace.hops.length; i++) {
      const [a, b] = [trace.hops[i - 1], trace.hops[i]]
      const k = [a.node, b.node].sort().join('>')
      const ok = a.ok && b.ok
      on.set(k, (on.get(k) ?? true) && ok)
    }
    if (trace.job) on.set(['broker', trace.job.worker].sort().join('>'), true)
    return on
  }, [trace])
  const onRoute = (id: string) => !trace || trace.hops.some((h) => h.node === id) || trace.job?.worker === id

  const src = useRef(traffic)
  src.current = traffic
  const active = !!traffic
  useEffect(() => {
    const g = dotsRef.current
    if (!g || !active || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const els = [...g.children] as SVGGElement[]
    let dots: Dot[] = []
    let seen = src.current!.now()
    let raf = 0
    const tick = (wall: number) => {
      const s = src.current
      if (s) {
        const t = s.now()
        const rec = s.rec()
        if (t > seen && t - seen < 3000) {
          for (let i = rec.traces.length - 1; i >= 0 && rec.traces[i].end > seen - 1000; i--) {
            const tr = rec.traces[i]
            if (tr.end > seen && tr.end <= t) dots.push({ hops: tr.hops, born: wall, job: false })
          }
          let jobs = 0
          for (let i = rec.jobs.length - 1; i >= 0 && rec.jobs[i].t > seen && jobs < 1; i--)
            if (rec.jobs[i].t <= t) { jobs++; if (i % 4 === 0) dots.push({ hops: [{ node: 'broker', ok: true }, { node: rec.jobs[i].worker, ok: true }], born: wall, job: true }) }
        }
        if (t !== seen) seen = t
      }
      dots = dots.filter((d) => wall - d.born < (d.hops.length - 1) * HOP_MS).slice(-POOL)
      for (let i = 0; i < POOL; i++) {
        const d = dots[i]
        const el = els[i]
        if (!d) { if (el.style.display !== 'none') el.style.display = 'none'; continue }
        const x = (wall - d.born) / HOP_MS
        const h = Math.max(0, Math.min(d.hops.length - 2, Math.floor(x)))
        const a = l.at[d.hops[h].node]
        const b = l.at[d.hops[h + 1].node]
        if (!a || !b) { el.style.display = 'none'; continue }
        const f = Math.max(0, Math.min(1, x - h))
        const e = f < 0.5 ? 2 * f * f : 1 - (2 - 2 * f) ** 2 / 2
        const p = point(curve(a, b, l), e)
        const failed = d.hops.slice(0, h + 1).some((q) => !q.ok) || (!d.hops[h + 1].ok && f > 0.5)
        el.style.display = ''
        el.setAttribute('transform', `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})`)
        el.setAttribute('class', failed ? 'dot bad' : d.job ? 'dot job' : 'dot')
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [l, active])

  return (
    <div className="topo" ref={box}>
      <svg viewBox={`0 0 ${l.w} ${l.h}`} role="group" aria-label={label}>
        <g className="edges">
          {edges.map(([a, b]) => {
            const d = path(curve(l.at[a], l.at[b], l))
            const s = snapshot?.nodes
            const far = s?.[b]
            const dead = far?.health === 'down' || s?.[a]?.health === 'down'
            const open = snapshot?.breakers[`${a}>${b}`]
            const hot = route ? route.get([a, b].sort().join('>')) : undefined
            // An API's share of a dependency's traffic is close to even, so the total sets the glow.
            const flow = far && !dead ? Math.min(1, Math.log10(1 + far.rps) / 2.7) : 0
            const cls = route ? (hot === undefined ? 'dim' : hot ? 'on' : 'broken') : dead ? 'dead' : open === 'open' ? 'open' : open === 'half-open' ? 'half' : ''
            return (
              <g key={a + b} className={cls}>
                <path d={d} className="wire" strokeDasharray={a === 'db' ? '3 6' : undefined} />
                {!route && flow > 0 && a !== 'db' && !cls && <path d={d} className="flow" style={{ opacity: 0.15 + flow * 0.65, strokeWidth: 1 + flow * 2.5 }} />}
                {(open === 'open' || open === 'half-open') && !route && (() => {
                  const p = point(curve(l.at[a], l.at[b], l), 0.5)
                  return <g transform={`translate(${p.x} ${p.y})`} className="gate"><circle r="9" /><path d={open === 'open' ? 'M-4 -4L4 4M4 -4L-4 4' : 'M-4 0H4'} /><title>{`Circuit breaker ${open}: ${nodeName(a)} to ${nodeName(b)}`}</title></g>
                })()}
              </g>
            )
          })}
        </g>
        <g ref={dotsRef}>
          {Array.from({ length: POOL }, (_, i) => (
            <g key={i} style={{ display: 'none' }} className="dot"><circle r="8" /><circle r="3.6" /></g>
          ))}
        </g>
        {nodes.map((id) => {
          const p = l.at[id]
          const n = snapshot?.nodes[id]
          const h = n?.health ?? 'healthy'
          const stat = !snapshot ? '' : !n ? 'new' : h === 'down' ? 'Down' : h === 'recovering' ? 'Recovering'
            : id === 'client' ? `${num(snapshot.offered)} req/s` : id === 'broker' ? `${num(n.queue)} queued`
            : l.tall ? `${num(n.rps)}/s` : `${num(n.rps)}/s  ${ms(n.ms)}`
          const showLoad = n && id !== 'client' && id !== 'lb'
          const short = l.nw < 100
          const text = short ? nodeName(id).replace('PostgreSQL', 'Postgres').replace('Message broker', 'Broker').replace('Worker', 'Wkr').replace('Read replica', 'Replica') : nodeName(id).replace('Message broker', 'Broker')
          return (
            <g
              key={id} transform={`translate(${p.x - l.nw / 2} ${p.y - l.nh / 2})`}
              className={`node ${h}${selected === id ? ' sel' : ''}${onRoute(id) ? '' : ' dim'}${onSelect ? ' can' : ''}`}
              tabIndex={onSelect ? 0 : undefined} role={onSelect ? 'button' : 'img'} aria-pressed={onSelect ? selected === id : undefined}
              aria-label={`${nodeName(id)}${n ? `, ${HEALTH_WORD[h]}, ${stat}` : ''}`}
              onClick={() => onSelect?.(id)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect?.(id) } }}
            >
              <rect className="halo" x="-5" y="-5" width={l.nw + 10} height={l.nh + 10} rx="13" />
              <rect className="body" width={l.nw} height={l.nh} rx="9" />
              {!l.tall && <g transform={`translate(10 ${l.nh / 2 - 13}) scale(.95)`} className="ico"><path d={iconPath(id)} /></g>}
              <text className="nm" x={l.tall ? l.nw / 2 : 38} y={l.nh / 2 + (stat ? -4 : 5)} textAnchor={l.tall ? 'middle' : 'start'}>{text}</text>
              <text className="st" x={l.tall ? l.nw / 2 : 38} y={l.nh / 2 + 14} textAnchor={l.tall ? 'middle' : 'start'}>{stat}</text>
              {showLoad && <>
                <rect className="track" x="10" y={l.nh - 8} width={l.nw - 20} height="3" rx="1.5" />
                <rect className="load" x="10" y={l.nh - 8} width={(l.nw - 20) * n.util} height="3" rx="1.5" />
              </>}
              {n && n.queue > 5 && id !== 'broker' && (
                <g transform={`translate(${l.nw - 6} -4)`} className="wait"><rect x="-58" y="-11" width="64" height="21" rx="10.5" /><text x="-26" y="4" textAnchor="middle">{n.queue > 999 ? '999+' : n.queue} wait</text></g>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

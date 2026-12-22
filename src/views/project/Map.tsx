import { useEffect, useMemo, useRef, useState } from 'react'
import { fns } from '../../analyze/project'
import { infraOf, observed, routeOf, type RtTrace } from '../../analyze/runtime'
import type { CompKind, Component, Edge, EdgeKind, Project } from '../../analyze/types'
import { go } from '../../nav'
import { store, useProject } from '../../projectStore'
import { ms, num } from '../../ui/format'
import { Head, Panel } from '../../ui/parts'
import { Need, openCode, Src, Sure } from './bits'

const LAYER: Record<CompKind, number> = { entry: 0, urls: 0, config: 0, view: 1, serializer: 2, service: 2, util: 2, task: 3, model: 3, database: 4, cache: 4, broker: 4, worker: 4, external: 4, container: 4 }
export const WORD: Record<CompKind, string> = { entry: 'Entry point', urls: 'Routes', config: 'Configuration', view: 'Views', serializer: 'Serializers', service: 'Services', util: 'Utilities', task: 'Tasks', model: 'Models', database: 'Database', cache: 'Cache', broker: 'Broker', worker: 'Worker', external: 'Outside service', container: 'Container' }
const REL: Record<EdgeKind, string> = { route: 'Route', call: 'Call', data: 'Data access', queue: 'Message', http: 'HTTP', import: 'Import' }

interface Node { id: string; label: string; sub: string; kind: CompKind | 'app'; layer: number; members: string[]; infra: boolean }
interface Line { from: string; to: string; edges: Edge[] }

/** Folds modules into their app when the app is collapsed. */
function build(p: Project, open: Set<string>, kinds: Set<EdgeKind>, quiet: boolean, links: Map<string, number>) {
  const nodes = new Map<string, Node>()
  const home = new Map<string, string>()
  for (const c of p.components) {
    if (quiet && (c.kind === 'config' || c.kind === 'util' || c.kind === 'entry') && open.has(c.app)) continue
    if (c.file && !open.has(c.app)) {
      const id = `app:${c.app}`
      const n = nodes.get(id) ?? { id, label: c.app, sub: '', kind: 'app' as const, layer: 0, members: [], infra: false }
      n.members.push(c.id)
      nodes.set(id, n)
      home.set(c.id, id)
    } else { nodes.set(c.id, { id: c.id, label: c.file ? `${c.app} / ${c.label}` : c.label, sub: WORD[c.kind], kind: c.kind, layer: LAYER[c.kind], members: [c.id], infra: !c.file }); home.set(c.id, c.id) }
  }
  for (const n of nodes.values()) if (n.kind === 'app') {
    const m = n.members.map((x) => p.byId.get(x)!)
    n.sub = `${m.length} module${m.length > 1 ? 's' : ''}`
    n.layer = m.some((x) => x.kind === 'urls' || x.kind === 'entry') && m.length < 5 ? 0 : m.some((x) => x.kind === 'view') ? 1 : m.some((x) => x.kind === 'service') ? 2 : 3
  }
  const lines = new Map<string, Line>()
  for (const e of p.edges) {
    const [a, b] = [home.get(e.from), home.get(e.to)]
    if (!a || !b || a === b || !e.relations.some((r) => kinds.has(r.kind))) continue
    const k = `${a}>${b}`
    const l = lines.get(k) ?? { from: a, to: b, edges: [] }
    l.edges.push(e)
    lines.set(k, l)
  }
  // Something can be observed that the code alone did not reveal, such as a query sent by a serializer.
  for (const k of links.keys()) {
    const [x, y] = k.split('>')
    const [a, b] = [home.get(x), home.get(y)]
    if (a && b && a !== b && !lines.has(`${a}>${b}`)) lines.set(`${a}>${b}`, { from: a, to: b, edges: [{ from: x, to: y, relations: [] }] })
  }
  // Many collapsed apps look alike by content, so order them by who depends on whom instead.
  const folded = [...nodes.values()].filter((n) => n.kind === 'app')
  if (folded.length > 4) {
    const pull = (n: Node) => { let o = 0; let i = 0; for (const l of lines.values()) { if (l.from === n.id) o++; if (l.to === n.id) i++ } return (o - i) / (o + i + 1) }
    const rank = new Map(folded.map((n) => [n.id, pull(n)]))
    folded.sort((a, b) => rank.get(b.id)! - rank.get(a.id)!).forEach((n, i) => (n.layer = Math.floor((i / folded.length) * 4)))
  }
  return { nodes: [...nodes.values()], lines: [...lines.values()], home }
}

const W = 168
const H = 52
type Pt = { x: number; y: number }
/** The curve between two placed nodes. Lines and moving dots share it, so dots ride the lines. */
function curve(a: Pt, b: Pt): [Pt, Pt, Pt, Pt] {
  const fwd = b.x > a.x + 1
  const back = b.x < a.x - 1
  const [x1, x2] = fwd ? [a.x + W, b.x] : back ? [a.x, b.x + W] : [a.x + W, b.x + W]
  const [y1, y2] = [a.y + H / 2, b.y + H / 2]
  const c = fwd || back ? Math.max(30, Math.abs(x2 - x1) / 2) : 46
  return [{ x: x1, y: y1 }, { x: x1 + (back ? -c : c), y: y1 }, { x: x2 + (fwd ? -c : c), y: y2 }, { x: x2, y: y2 }]
}
const along = ([a, b, c, d]: Pt[], t: number): Pt => {
  const u = 1 - t
  const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return { x: k[0] * a.x + k[1] * b.x + k[2] * c.x + k[3] * d.x, y: k[0] * a.y + k[1] * b.y + k[2] * c.y + k[3] * d.y }
}
/** One moving dot: a recorded query, cache call or HTTP call, going out or coming back. */
interface Flight { from: string; to: string; at: number; back: boolean; bad: boolean }
const LEG = 520
const POOL = 360
function place(nodes: Node[], lines: Line[]) {
  // A crowded layer is split into several columns so the map stays readable.
  const cols: Node[][] = []
  for (let l = 0; l < 5; l++) { const c = nodes.filter((n) => n.layer === l).sort((a, b) => a.label.localeCompare(b.label)); const per = c.length > 26 ? Math.ceil(c.length / Math.ceil(c.length / 18)) : 13; for (let i = 0; i < c.length; i += per) cols.push(c.slice(i, i + per)) }
  const pos = new Map<string, number>()
  cols.forEach((c) => c.forEach((n, i) => pos.set(n.id, (i + 0.5) / c.length)))
  // Pull each node towards the average height of its neighbours to reduce crossings.
  for (let pass = 0; pass < 6; pass++) for (const c of cols) {
    const want = new Map(c.map((n) => { const v = lines.flatMap((l) => (l.from === n.id ? [pos.get(l.to)!] : l.to === n.id ? [pos.get(l.from)!] : [])); return [n.id, v.length ? v.reduce((a, b) => a + b, 0) / v.length : pos.get(n.id)!] }))
    c.sort((a, b) => want.get(a.id)! - want.get(b.id)!)
    c.forEach((n, i) => pos.set(n.id, (i + 0.5) / c.length))
  }
  const tall = Math.max(6, ...cols.map((c) => c.length)) * 66
  const gap = 62
  const at = new Map<string, { x: number; y: number }>()
  cols.forEach((c, i) => c.forEach((n, j) => at.set(n.id, { x: 14 + i * (W + gap), y: 14 + (tall / c.length) * (j + 0.5) - H / 2 })))
  return { at, w: 28 + cols.length * (W + gap) - gap + 44, h: tall + 28 }
}

export function ArchitectureMap() {
  const s = useProject()
  const p = s.project
  return p ? <Canvas key={p.at} p={p} /> : <><Head title="Architecture map">See how the parts of a project connect.</Head><Need what="The map is drawn from the routes, imports and calls in your code." /></>
}

function Canvas({ p }: { p: Project }) {
  const s = useProject()
  const apps = useMemo(() => [...new Set(p.components.filter((c) => c.file).map((c) => c.app))], [p])
  const small = p.components.filter((c) => c.file).length <= 40
  const [open, setOpen] = useState<Set<string>>(() => new Set(small ? apps : s.comp ? [p.byId.get(s.comp)?.app ?? ''] : []))
  const [kinds, setKinds] = useState<Set<EdgeKind>>(new Set(['route', 'call', 'data', 'queue', 'http']))
  const [quiet, setQuiet] = useState(true)
  const [zoom, setZoom] = useState(0)
  const [line, setLine] = useState<Line | null>(null)
  const [q, setQ] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const [wide, setWide] = useState(900)
  useEffect(() => { const ro = new ResizeObserver(([e]) => setWide(e.contentRect.width)); ro.observe(box.current!); return () => ro.disconnect() }, [])

  const seen = useMemo(() => observed(p, s.runtime), [p, s.runtime])
  const linkKey = [...seen.links.keys()].join()
  // Counts change with every live request, but the layout only needs to follow new links.
  const g = useMemo(() => build(p, open, kinds, quiet, seen.links), [p, open, kinds, quiet, linkKey])
  const l = useMemo(() => place(g.nodes, g.lines), [g])
  const sel = s.comp ? g.home.get(s.comp) ?? null : null
  const scale = Math.max(0.35, Math.min(1.6, Math.min(1, Math.max(0.82, wide / l.w)) * 1.2 ** zoom))
  const near = new Set<string>()
  if (sel) { near.add(sel); for (const x of g.lines) if (x.from === sel || x.to === sel) { near.add(x.from); near.add(x.to) } }
  const found = q.trim() ? p.components.filter((c) => `${c.app}/${c.label} ${c.file ?? ''}`.toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8) : []
  const choose = (c: Component) => { if (c.file && !open.has(c.app)) setOpen(new Set([...open, c.app])); if (quiet && ['config', 'util', 'entry'].includes(c.kind)) setQuiet(false); setLine(null); setQ(''); s.set({ comp: c.id }) }
  useEffect(() => { const a = sel && l.at.get(sel); if (a && box.current) box.current.scrollTo({ left: a.x * scale - 160, top: a.y * scale - 160 }) }, [sel, l])
  const toggle = <T,>(set: Set<T>, v: T) => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); return n }
  // Moving dots replay the runtime data. Nothing moves without it, so the map never suggests traffic it has not seen.
  const dots = useRef<SVGGElement>(null)
  const flights = useRef<Flight[]>([])
  const pairs = useMemo(() => new Set(g.lines.flatMap((x) => [`${x.from}>${x.to}`, `${x.to}>${x.from}`])), [g])
  const where = useRef({ l, home: g.home, pairs })
  where.current = { l, home: g.home, pairs }
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const [flying, setFlying] = useState(0)
  const launch = (t: RtTrace, base: number) => {
    const { home, pairs: drawn } = where.current
    const view = routeOf(p, t)?.loc.file ?? t.spans.find((x) => x.caller)?.caller?.file
    const origin = view ? home.get(view) : undefined
    // A burst of identical queries is spread over the request's own timeline, stretched so it can be followed.
    const spread = Math.min(3200, Math.max(400, t.spans.length * 24))
    let n = 0
    for (const x of t.spans) {
      const infra = infraOf(p, x)
      const from = (x.caller && home.get(x.caller.file)) || origin
      const to = infra && home.get(infra.id)
      if (!from || !to || from === to || !drawn.has(`${from}>${to}`)) continue
      const at = base + (t.ms ? x.start / t.ms : 0) * spread
      flights.current.push({ from, to, at, back: false, bad: !!x.error }, { from: to, to: from, at: at + LEG, back: true, bad: !!x.error })
      n++
    }
    return n
  }
  const replay = () => {
    const list = (s.runtime?.traces ?? []).slice(-30)
    let base = performance.now()
    for (const t of list) { launch(t, base); base += Math.min(3200, Math.max(400, t.spans.length * 24)) + 500 }
    setFlying(Date.now())
  }
  // Live: requests arriving from the agent fly as soon as they are polled.
  const known = useRef<Set<string> | null>(null)
  useEffect(() => {
    const ts = s.runtime?.traces ?? []
    if (!known.current) { known.current = new Set(ts.map((t) => t.id)); return }
    const fresh = ts.filter((t) => !known.current!.has(t.id))
    fresh.forEach((t, i) => { known.current!.add(t.id); if (s.mode === 'live' && !still) launch(t, performance.now() + i * 250) })
  }, [s.runtime])
  useEffect(() => {
    const el = dots.current
    if (!el || still) return
    const pool = [...el.children] as SVGGElement[]
    let raf = 0
    const tick = (now: number) => {
      const { l: lay } = where.current
      flights.current = flights.current.filter((f) => now < f.at + LEG)
      let i = 0
      for (const f of flights.current) {
        if (i >= POOL) break
        if (now < f.at) continue
        const a = lay.at.get(f.from)
        const b = lay.at.get(f.to)
        if (!a || !b) continue
        const k = (now - f.at) / LEG
        const e = k < 0.5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2
        // Going out, a dot follows the drawn curve. Coming back, it follows the same curve the other way.
        const pt = f.back ? along(curve(b, a), 1 - e) : along(curve(a, b), e)
        const d = pool[i++]
        d.style.display = ''
        d.setAttribute('transform', `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`)
        d.setAttribute('class', `dot${f.bad ? ' bad' : f.back ? ' back' : ''}`)
      }
      for (; i < POOL; i++) if (pool[i].style.display !== 'none') pool[i].style.display = 'none'
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [still])
  const bad = (n: Node) => p.findings.filter((f) => f.locs.some((x) => n.members.includes(x.file))).length
  return (
    <>
      <Head title="Architecture map" side={<div className="find"><input id="map-search" type="text" placeholder="Find a module" aria-label="Find a module" value={q} onChange={(e) => setQ(e.target.value)} />{found.length > 0 && <ul>{found.map((c) => <li key={c.id}><button type="button" onClick={() => choose(c)}>{c.file ? `${c.app} / ${c.label}` : c.label}<span>{WORD[c.kind]}</span></button></li>)}</ul>}</div>}>
        Drawn from the code. A line means the code refers to something, not that it is running.
      </Head>
      <div className={line || s.comp ? 'cols wide' : 'cols'}>
        <Panel className="stage mapstage">
          <div className="palette">
            {(['route', 'call', 'data', 'queue', 'http', 'import'] as EdgeKind[]).map((k) => <button key={k} type="button" className={`k-${k}`} aria-pressed={kinds.has(k)} onClick={() => setKinds(toggle(kinds, k))}><i />{REL[k]}</button>)}
            <button type="button" aria-pressed={!quiet} onClick={() => setQuiet(!quiet)}>Settings and utilities</button>
            <button type="button" onClick={() => setOpen(new Set(open.size ? [] : apps))}>{open.size ? 'Collapse all' : 'Expand all'}</button>
            {s.runtime && !still && <button type="button" className="play" onClick={replay}>{flying && flights.current.length ? 'Play again' : 'Play recorded traffic'}</button>}
            <span className="zoom"><button type="button" aria-label="Zoom out" onClick={() => setZoom(zoom - 1)}>−</button><button type="button" aria-label="Zoom in" onClick={() => setZoom(zoom + 1)}>+</button></span>
          </div>
          <div className="canvas" ref={box} tabIndex={0} role="region" aria-label="Architecture map, scrollable">
            <svg className={g.lines.length > 50 ? 'busy' : ''} width={l.w * scale} height={l.h * scale} viewBox={`0 0 ${l.w} ${l.h}`} onClick={() => { setLine(null); s.set({ comp: null }) }}>
              {g.lines.map((x) => {
                const [p0, p1, p2, p3] = curve(l.at.get(x.from)!, l.at.get(x.to)!)
                const d = `M${p0.x} ${p0.y}C${p1.x} ${p1.y} ${p2.x} ${p2.y} ${p3.x} ${p3.y}`
                const [x2, y2] = [p3.x, p3.y]
                const rel = x.edges.flatMap((e) => e.relations).filter((r) => kinds.has(r.kind))
                const kind = (['queue', 'http', 'data', 'route', 'call', 'import'] as EdgeKind[]).find((k) => rel.some((r) => r.kind === k)) ?? 'data'
                const sure = !rel.length || rel.some((r) => r.certainty === 'confirmed')
                const hit = x.edges.reduce((n, e) => n + (seen.links.get(`${e.from}>${e.to}`) ?? 0), 0)
                const dim = line ? line.from !== x.from || line.to !== x.to : sel ? x.from !== sel && x.to !== sel : false
                return <g key={x.from + x.to} className={`rel k-${kind}${sure ? '' : ' soft'}${dim ? ' dim' : ''}${hit ? ' seen' : ''}`} onClick={(e) => { e.stopPropagation(); setLine(x) }}><path className="grab" d={d} /><path className="ln" d={d} /><circle cx={x2} cy={y2} r="3" /></g>
              })}
              {g.nodes.map((n) => {
                const a = l.at.get(n.id)!
                const o = n.members.reduce((t, m) => t + (seen.nodes.get(m)?.count ?? 0), 0)
                const f = bad(n)
                return (
                  <g key={n.id} transform={`translate(${a.x} ${a.y})`} className={`mod ${n.infra ? 'infra' : n.kind}${sel === n.id ? ' sel' : ''}${(sel && !near.has(n.id)) || (line && n.id !== line.from && n.id !== line.to) ? ' dim' : ''}${o ? ' seen' : ''}`}
                    role="button" tabIndex={0} aria-pressed={sel === n.id} aria-label={`${n.label}, ${n.sub}${f ? `, ${f} findings` : ''}`}
                    onClick={(e) => { e.stopPropagation(); setLine(null); if (n.kind === 'app') setOpen(toggle(open, n.label)); s.set({ comp: sel === n.id ? null : n.members[0] }) }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (n.kind === 'app') setOpen(toggle(open, n.label)); s.set({ comp: n.members[0] }) } }}>
                    <rect width={W} height={H} rx={n.infra ? 24 : 8} />
                    <text x={n.infra ? 18 : 11} y="22" className="nm">{n.label.length > (n.infra ? 18 : 21) ? `${n.label.slice(0, n.infra ? 17 : 20)}…` : n.label}<title>{n.label}</title></text>
                    <text x={n.infra ? 18 : 11} y="40" className="st">{n.infra && o ? `Seen ${num(o)}×` : `${n.kind === 'app' ? `${n.sub}, expand` : n.sub}${o ? ` · seen ${num(o)}×` : ''}`}</text>
                    {f > 0 && <g transform={`translate(${W - 13} 0)`} className="flag"><circle r="9.5" /><text y="4.5" textAnchor="middle">{f}</text><title>{`${f} findings`}</title></g>}
                  </g>
                )
              })}
              <g ref={dots} className="flights" aria-hidden="true">{Array.from({ length: POOL }, (_, i) => <g key={i} style={{ display: 'none' }} className="dot"><circle r="7" /><circle r="3.4" /></g>)}</g>
            </svg>
          </div>
          <p className="cap">Solid lines were found in the code. Dashed lines come from configuration or a guess.{seen.links.size ? ' Green lines were also seen in the runtime data.' : ''} Numbers mark findings.{s.runtime ? ` Moving dots are recorded operations: each one is a real query, cache call or HTTP call, going out and coming back.${s.mode === 'live' ? ' New requests appear as they happen.' : ''}` : ''} Select a module or a line to see the code behind it.</p>
        </Panel>
        {(line || s.comp) && <Panel className="insp">{line ? <LineInfo p={p} line={line} kinds={kinds} seen={seen} /> : s.comp && p.byId.get(s.comp) ? <Details p={p} c={p.byId.get(s.comp)!} seen={seen} onClose={open.has(p.byId.get(s.comp)!.app) && !!p.byId.get(s.comp)!.file ? () => { const a = p.byId.get(s.comp!)!.app; s.set({ comp: null }); setOpen(toggle(open, a)) } : undefined} /> : null}</Panel>}
      </div>
    </>
  )
}

function LineInfo({ p, line, kinds, seen }: { p: Project; line: Line; kinds: Set<EdgeKind>; seen: ReturnType<typeof observed> }) {
  const name = (id: string) => (id.startsWith('app:') ? id.slice(4) : p.byId.get(id)?.file ?? p.byId.get(id)?.label ?? id)
  const hit = line.edges.reduce((n, e) => n + (seen.links.get(`${e.from}>${e.to}`) ?? 0), 0)
  const rows = line.edges.flatMap((e) => e.relations.filter((r) => kinds.has(r.kind)).map((r) => ({ e, r })))
  return (
    <>
      <h2 className="wrap">{name(line.from)} → {name(line.to)}</h2>
      {hit > 0 && <p className="good">Observed {num(hit)} times in the runtime data.</p>}
      {!rows.length && <p className="quiet">Only the runtime data shows this. The code reaches it indirectly, for example through a serializer or a lazy relation.</p>}
      <ul className="why">{rows.slice(0, 30).map(({ e, r }, i) => <li key={i}><div><b>{r.note[0].toUpperCase() + r.note.slice(1)}</b><Sure c={r.certainty} /></div>{line.edges.length > 1 && <span className="quiet">{name(e.from)}</span>}{r.locs.slice(0, 4).map((x) => <Src key={x.file + x.line} loc={x} />)}</li>)}</ul>
      {rows.length > 30 && <p className="cap">and {rows.length - 30} more</p>}
    </>
  )
}

function Details({ p, c, seen, onClose }: { p: Project; c: Component; seen: ReturnType<typeof observed>; onClose?: () => void }) {
  const f = p.files.find((x) => x.path === c.file)
  const rel = (dir: 'from' | 'to') => p.edges.filter((e) => e[dir === 'from' ? 'to' : 'from'] === c.id && e.relations.some((r) => r.kind !== 'import'))
  const o = seen.nodes.get(c.id)
  const finds = p.findings.filter((x) => x.locs.some((l) => l.file === c.file))
  const label = (id: string) => { const x = p.byId.get(id)!; return x.file ? `${x.app} / ${x.label}` : x.label }
  const list = (title: string, es: Edge[], side: 'from' | 'to') => es.length > 0 && <><h3>{title}</h3><ul className="names">{es.slice(0, 14).map((e) => <li key={e[side]}><button type="button" className="link" onClick={() => store.set({ comp: e[side] })}>{label(e[side])}</button><span className="quiet"> {e.relations.filter((r) => r.kind !== 'import').map((r) => r.note).slice(0, 2).join(', ')}</span></li>)}</ul></>
  return (
    <>
      <div><h2>{c.file ? `${c.app} / ${c.label}` : c.label}</h2><p className="quiet">{WORD[c.kind]}{f ? `, ${num(f.lines)} lines` : ''}</p></div>
      {!c.file && <p><span className={`tag ${o ? 'verified' : 'configured'}`}>{o ? `Observed ${num(o.count)} times` : 'Configured, not checked'}</span></p>}
      {o && <p className="quiet">{c.file ? `Handled ${num(o.count)} recorded requests` : `${ms(o.ms / o.count)} per operation on average`}{o.errors ? `, ${o.errors} failed` : ''}.</p>}
      {c.note && <p className="quiet">{c.note}</p>}
      {finds.length > 0 && <ul className="names">{finds.slice(0, 5).map((x) => <li key={x.id}><button type="button" className="link warn" onClick={() => { store.set({ finding: x.id }); go('findings') }}>{x.title}</button></li>)}</ul>}
      {f && <><h3>Inside</h3><ul className="names mono">{[...f.classes.map((x) => ({ n: `class ${x.name}`, l: x.line })), ...fns(f).filter((x) => !x.cls).map((x) => ({ n: `${x.async ? 'async ' : ''}def ${x.qual}`, l: x.line }))].sort((a, b) => a.l - b.l).slice(0, 14).map((x) => <li key={x.l}><button type="button" className="link" onClick={() => openCode({ file: f.path, line: x.l })}>{x.n}</button></li>)}</ul></>}
      {list('Uses', rel('to'), 'to')}
      {list('Used by', rel('from'), 'from')}
      {!c.file && <><h3>Configured in</h3><div className="stackv tight">{c.locs.slice(0, 5).map((x) => <Src key={x.file + x.line} loc={x} />)}</div></>}
      <div className="btns">{f && <button type="button" className="ghost" onClick={() => openCode({ file: f.path, line: 1 })}>Read the code</button>}{onClose && <button type="button" className="ghost" onClick={onClose}>Collapse {c.app}</button>}</div>
    </>
  )
}

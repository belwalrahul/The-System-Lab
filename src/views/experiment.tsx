import { useState } from 'react'
import { CONFIG_LABELS, DEFAULT_CONFIG, MODEL, PRESETS, nodeName, nodesFor } from '../engine/config'
import { compare, configDiff, headline } from '../engine/report'
import { sweep, type SweepPoint } from '../engine/run'
import { faultText } from '../engine/sim'
import type { Config, FaultKind, FaultSpec, Run, ScheduledFault, Workload } from '../engine/types'
import { useLab } from '../lab'
import { go, handoff } from '../nav'
import { Chart } from '../ui/Chart'
import { ms, num, pct } from '../ui/format'
import { Icon } from '../ui/icons'
import { ConfigForm, Events, Head, Panel, Seg, Slider, Vitals, WorkloadForm } from '../ui/parts'
import { Topology } from '../ui/Topology'
import { liveTraffic } from './observe'
import { CompareTable } from './investigate'

const FAULTS: Record<string, { kind: FaultKind; label: string; about: string }[]> = {
  api: [{ kind: 'down', label: 'Take offline', about: 'The process dies and drops every request it holds.' }, { kind: 'latency', label: 'Hold responses', about: 'Every answer is late. Above 3000 ms the clients time out.' }, { kind: 'slow', label: 'Starve the CPU', about: 'The same work needs more processor time.' }],
  cache: [{ kind: 'down', label: 'Take offline', about: 'Lookups fail at once, and the data is gone when it returns.' }, { kind: 'latency', label: 'Add network latency', about: 'Every lookup takes longer, hits included.' }],
  db: [{ kind: 'down', label: 'Cut the connection', about: 'Queries are refused until it returns.' }, { kind: 'latency', label: 'Add network latency', about: 'Each query holds its connection for longer.' }, { kind: 'slow', label: 'Slow down queries', about: 'Like a missing index or a busy disk.' }],
  broker: [{ kind: 'down', label: 'Take offline', about: 'Orders cannot be queued, so they fail.' }],
  worker: [{ kind: 'pause', label: 'Pause', about: 'It stops taking messages.' }, { kind: 'slow', label: 'Overload', about: 'Each job takes longer to finish.' }, { kind: 'down', label: 'Crash', about: 'Unfinished messages return to the queue.' }],
}
FAULTS['db-replica'] = FAULTS.db
const faultsOf = (id: string) => FAULTS[id.replace(/-\d+$/, '')] ?? []

export function ChaosLab() {
  const l = useLab()
  const [sel, setSel] = useState(handoff.target ?? 'api-1')
  const [latency, setLatency] = useState(300)
  const [factor, setFactor] = useState(10)
  const [secs, setSecs] = useState(20)
  const nodes = nodesFor(l.config)
  const targets = nodes.filter((n) => faultsOf(n).length)
  const id = targets.includes(sel) ? sel : targets[0]
  const options = faultsOf(id)
  const { now } = l
  // Before the oldest active fault began, so "normal" does not drift while things are broken.
  const start = Math.min(...now.faults.map((f) => f.startedAt), Infinity)
  const before = l.sim.snapshots.filter((s) => s.t <= start && s.t > start - 10000)
  const mean = (f: (s: (typeof before)[number]) => number) => before.reduce((a, s) => a + f(s), 0) / Math.max(1, before.length)
  const breakers = Object.entries(now.breakers)
  return (
    <>
      <Head title="Chaos lab" side={<button type="button" className="ghost" onClick={() => l.reset()}><Icon name="reset" size={16} />Reset the system</button>}>
        Break one thing and watch how far the damage travels. Every fault ends by itself, and nothing here touches a real service.
      </Head>
      <div className="cols wide">
        <Panel className="stage"><Topology nodes={nodes} snapshot={now} selected={id} onSelect={(n) => faultsOf(n).length && setSel(n)} traffic={liveTraffic} label="System under test. Select a part to break." /></Panel>
        <Panel title={`Break ${nodeName(id)}`} className="insp">
          <label className="inline">Target <select id="chaos-target" value={id} onChange={(e) => setSel(e.target.value)}>{targets.map((t) => <option key={t} value={t}>{nodeName(t)}</option>)}</select></label>
          <div className="stackv tight">
            {options.map((o) => {
              const spec: FaultSpec = { kind: o.kind, target: id, amount: o.kind === 'latency' ? latency : o.kind === 'slow' ? factor : 0, durationS: secs }
              const on = now.faults.find((f) => f.target === id && f.kind === o.kind)
              return <button key={o.kind} type="button" className="break" onClick={() => l.inject(spec)}><b>{on ? 'Restart: ' : ''}{o.label}{o.kind === 'latency' ? ` +${latency} ms` : o.kind === 'slow' ? ` ${factor}×` : ''}</b><span>{o.about}</span></button>
            })}
          </div>
          {options.some((o) => o.kind === 'latency') && <Slider id="chaos-lat" label="Added latency" min={50} max={4000} step={50} value={latency} show={ms(latency)} onChange={setLatency} />}
          {options.some((o) => o.kind === 'slow') && <Slider id="chaos-slow" label="Slowdown" min={2} max={40} value={factor} show={`${factor}×`} onChange={setFactor} />}
          <Seg label="Fault duration" value={secs} options={[10, 20, 40, 90].map((v) => ({ v, l: `${v} s` }))} onChange={setSecs} />
        </Panel>
      </div>
      {now.faults.length > 0 && <div className="active" role="status">
        {now.faults.map((f) => <div key={f.id}><Icon name="chaos" size={18} /><b>{faultText(f)}</b><span>{f.endsAt - l.sim.now > 600000 ? 'until you leave the challenge' : `${Math.max(0, Math.ceil((f.endsAt - l.sim.now) / 1000))} s left`}</span>{!l.challenge && <button type="button" onClick={() => l.clearFault(f.id)}>End now</button>}</div>)}
        {before.length > 2 && <p>Before the fault: p95 {ms(mean((s) => s.p95 ?? 0))}, errors {pct(mean((s) => s.errorRate), 1)}. Now: p95 {ms(now.p95)}, errors {pct(now.errorRate, 1)}.</p>}
      </div>}
      <Vitals rec={l.live} />
      <div className="cols even">
        <Panel title="What happened" side={<button type="button" className="link" onClick={() => go('replay', { rec: 'live', t: Math.max(0, l.sim.now - 30000) })}>Replay it</button>}><Events events={[...l.sim.events].reverse()} limit={40} empty="Pick a part of the system above and break it. Events appear here in the order the system notices them." /></Panel>
        <Panel title="Circuit breakers">
          {breakers.length ? <><ul className="gates">{breakers.map(([k, v]) => { const [a, b] = k.split('>'); return <li key={k}><span>{nodeName(a)} → {nodeName(b)}</span><b className={v === 'open' ? 'bad' : v === 'half-open' ? 'warn' : 'good'}>{v}</b></li> })}</ul>
            <p className="cap">Closed lets calls through. After {l.config.breakerThreshold} failures in a row it opens and fails calls instantly. {l.config.breakerOpenS} s later it goes half-open and tests with one call at a time.</p></>
            : <p className="quiet">Circuit breakers are off. Turn them on under Architecture to see calls to a broken database stop.</p>}
        </Panel>
      </div>
    </>
  )
}

const PLANS: { id: string; label: string; fault?: Omit<ScheduledFault, 'atS' | 'durationS'> }[] = [
  { id: 'none', label: 'No failure' },
  { id: 'api', label: 'API 1 goes offline', fault: { kind: 'down', target: 'api-1', amount: 0 } },
  { id: 'db', label: 'PostgreSQL becomes unreachable', fault: { kind: 'down', target: 'db', amount: 0 } },
  { id: 'slowdb', label: 'PostgreSQL runs 20× slower', fault: { kind: 'slow', target: 'db', amount: 20 } },
  { id: 'cache', label: 'Redis goes offline', fault: { kind: 'down', target: 'cache', amount: 0 } },
  { id: 'worker', label: 'Worker 1 pauses', fault: { kind: 'pause', target: 'worker-1', amount: 0 } },
]
const RATES = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]
const BASE = 'var(--base)'
const TEST = 'var(--cyan)'

export function TrafficArena() {
  const l = useLab()
  const [w, setW] = useState<Workload>({ rps: 500, reads: 0.8, shape: 'steady' })
  const [cfg, setCfg] = useState<Config>(DEFAULT_CONFIG)
  const [plan, setPlan] = useState('none')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<number | null>(null)
  const [a, setA] = useState<string | null>(null)
  const [b, setB] = useState<string | null>(null)
  const [curve, setCurve] = useState<{ label: string; pts: SweepPoint[] }[]>([])
  const [sweeping, setSweeping] = useState(false)
  const base = l.runs.find((r) => r.id === a) ?? l.runs[0]
  const test = l.runs.find((r) => r.id === b) ?? l.runs.find((r) => r !== base)
  const fault = PLANS.find((p) => p.id === plan)!.fault
  const usable = !fault || nodesFor(cfg).includes(fault.target)
  const diff = configDiff(DEFAULT_CONFIG, cfg)
  const auto = `${w.rps} req/s ${w.shape}${diff.length ? `, ${diff.map((d) => `${d.label.toLowerCase().replace('api', 'API').replace('redis', 'Redis')} ${d.to}`).slice(0, 2).join(', ')}` : ''}${fault ? `, ${PLANS.find((p) => p.id === plan)!.label}` : ''}`
  const start = async (asBase: boolean) => {
    setBusy(0)
    const r = await l.run({ name: name.trim() || auto, config: cfg, workload: w, seed: l.seed, durationS: 60, faults: fault && usable ? [{ ...fault, atS: 20, durationS: 20 }] : [] }, setBusy)
    if (asBase) setA(r.id)
    else setB(r.id)
    setBusy(null)
    setName('')
  }
  const find = async () => {
    setSweeping(true)
    const label = diff.length ? diff.map((d) => `${d.label} ${d.to}`).slice(0, 2).join(', ') : 'Default stack'
    const pts: SweepPoint[] = []
    const old = curve.filter((c) => c.label !== label).slice(-1)
    await sweep({ name: 'sweep', config: cfg, workload: w, seed: l.seed, durationS: 20, faults: [] }, RATES, (p) => { pts.push(p); setCurve([...old, { label, pts: [...pts] }]) })
    setSweeping(false)
  }
  const last = curve[curve.length - 1]
  const knee = last?.pts.find((p) => p.errorRate > 0.01 || (p.p95 ?? 1e9) > 250)
  const series = (f: (s: Run['snapshots'][number]) => number | null) => [base, test].filter((r): r is Run => !!r).map((r, i) => ({ name: r.spec.name, color: i ? TEST : BASE, dash: !i, points: r.snapshots.map((s) => [s.t, f(s)] as [number, number | null]) }))
  const bands = [base, test].flatMap((r) => r?.spec.faults ?? []).slice(0, 1).map((f) => ({ from: f.atS * 1000, to: (f.atS + f.durationS) * 1000, label: faultText(f) }))
  return (
    <>
      <Head title="Traffic arena">Run the same minute of traffic against two setups and compare. Both get identical requests, so any difference comes from what you changed.</Head>
      <div className="cols side">
        <Panel title="Set up a run">
          <WorkloadForm id="arena" value={w} onChange={setW} />
          <label className="fieldv" htmlFor="arena-plan">Failure, from 0:20 to 0:40<select id="arena-plan" value={plan} onChange={(e) => setPlan(e.target.value)}>{PLANS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
          {!usable && <p className="quiet">This setup has no {nodeName(fault!.target)}, so the failure will be skipped.</p>}
          <details className="more"><summary>Architecture{diff.length ? ` (${diff.length} changed)` : ''}</summary><ConfigForm id="arena" value={cfg} base={DEFAULT_CONFIG} onChange={setCfg} /></details>
          <label className="fieldv" htmlFor="arena-name">Name<input id="arena-name" type="text" maxLength={60} placeholder={auto} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <div className="btns"><button type="button" className="primary" disabled={busy !== null} onClick={() => start(false)}><Icon name="play" size={16} />{busy !== null ? `Running ${Math.round(busy * 100)}%` : 'Run experiment'}</button><button type="button" className="ghost" disabled={busy !== null} onClick={() => start(true)}>Run as baseline</button></div>
        </Panel>
        <div className="stackv">
          {base && test ? <Panel title={headline(base, test)} side={<button type="button" className="link" onClick={() => go('reports')}>Open reports</button>}>
            <Chart title="p95 latency" series={series((s) => s.p95)} fmt={ms} bands={bands} />
            <Chart title="Successful responses per second" series={series((s) => s.ok)} fmt={num} bands={bands} height={160} />
            <Chart title="Error rate" series={series((s) => s.errorRate)} fmt={(n) => pct(n)} bands={bands} height={130} minMax={0.05} />
          </Panel> : <Panel><p className="quiet">Preparing the first runs…</p></Panel>}
        </div>
      </div>
      <div className="cols even">
        {base && test && <Panel title="Side by side"><CompareTable a={base} b={test} rows={compare(base, test).slice(0, 7)} /></Panel>}
        <Panel title="Run history"><ul className="runs">{[...l.runs].reverse().map((r) => <li key={r.id}><div><b>{r.spec.name}</b><span>{num(r.summary.throughput)} req/s, p95 {ms(r.summary.p95)}, {pct(r.summary.errorRate, 1)} errors</span></div>
          <button type="button" aria-pressed={r === base} onClick={() => setA(r.id)}>Baseline</button><button type="button" aria-pressed={r === test} onClick={() => setB(r.id)}>Compare</button>
          <button type="button" className="x" aria-label={`Delete ${r.spec.name}`} disabled={l.runs.length < 3} onClick={() => l.removeRun(r.id)}><Icon name="x" size={15} /></button></li>)}</ul></Panel>
      </div>
      <Panel title="Find the breaking point" side={<button type="button" className="ghost sm" disabled={sweeping} onClick={find}>{sweeping ? `Testing ${RATES[last?.pts.length ?? 0] ?? 1000} req/s` : 'Test this setup from 50 to 1000 req/s'}</button>}>
        {last ? <>
          <p className="lead">{sweeping ? 'Raising the traffic step by step.' : knee ? `This setup stops keeping up at about ${knee.rps} req/s, where p95 is ${ms(knee.p95)} and ${pct(knee.errorRate, 1)} of requests fail.` : 'This setup handled every step up to 1000 req/s.'}</p>
          <div className="cols even">
            <Chart title="p95 latency by request rate" xFmt={(x) => `${Math.round(x)}/s`} fmt={ms} xTicks={[50, 250, 500, 750, 1000]} series={curve.map((c, i) => ({ name: c.label, color: i === curve.length - 1 ? TEST : BASE, dash: i !== curve.length - 1, points: c.pts.map((p) => [p.rps, p.p95]) }))} />
            <Chart title="Error rate by request rate" xFmt={(x) => `${Math.round(x)}/s`} fmt={(n) => pct(n)} minMax={0.05} xTicks={[50, 250, 500, 750, 1000]} series={curve.map((c, i) => ({ name: c.label, color: i === curve.length - 1 ? TEST : BASE, dash: i !== curve.length - 1, points: c.pts.map((p) => [p.rps, p.errorRate]) }))} />
          </div></> : <p className="quiet">Latency barely moves until a resource runs out, then climbs fast. This raises the traffic in steps to find that point. Change the architecture and test again to see it move.</p>}
      </Panel>
    </>
  )
}

const ADD: { label: string; icon: string; can: (c: Config) => boolean; add: (c: Config) => Config }[] = [
  { label: 'API replica', icon: 'api', can: (c) => c.replicas < 6, add: (c) => ({ ...c, replicas: c.replicas + 1 }) },
  { label: 'Redis cache', icon: 'cache', can: (c) => !c.cache, add: (c) => ({ ...c, cache: true }) },
  { label: 'Read replica', icon: 'db', can: (c) => !c.readReplica, add: (c) => ({ ...c, readReplica: true }) },
  { label: 'Message queue', icon: 'broker', can: (c) => !c.queue, add: (c) => ({ ...c, queue: true }) },
  { label: 'Worker', icon: 'worker', can: (c) => c.queue && c.workers < 6, add: (c) => ({ ...c, workers: c.workers + 1 }) },
]
function removal(id: string, c: Config): { label: string; next: Config } | null {
  if (id.startsWith('api-') && c.replicas > 1) return { label: 'Remove one API replica', next: { ...c, replicas: c.replicas - 1 } }
  if (id === 'cache') return { label: 'Remove Redis', next: { ...c, cache: false } }
  if (id === 'db-replica') return { label: 'Remove the read replica', next: { ...c, readReplica: false } }
  if (id === 'broker') return { label: 'Remove the queue and workers', next: { ...c, queue: false } }
  if (id.startsWith('worker-') && c.workers > 1) return { label: 'Remove one worker', next: { ...c, workers: c.workers - 1 } }
  return null
}
const same = (a: Config, b: Config) => !configDiff(a, b).length

export function Architecture() {
  const l = useLab()
  const [draft, setDraft] = useState<Config>(l.config)
  const [undo, setUndo] = useState<Config[]>([])
  const [sel, setSel] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<{ a: Run; b: Run } | null>(null)
  const change = (c: Config) => { setUndo([...undo.slice(-30), draft]); setDraft(c) }
  const nodes = nodesFor(draft)
  const picked = sel && nodes.includes(sel) ? sel : null
  const diff = configDiff(l.config, draft)
  const rm = picked ? removal(picked, draft) : null
  const preset = PRESETS.find((p) => same(p.config, draft))
  const test = async () => {
    setBusy(true)
    const s = { workload: l.workload, seed: l.seed, durationS: 60, faults: [] }
    const a = await l.run({ ...s, name: 'Current design', config: l.config })
    const b = await l.run({ ...s, name: 'New design', config: draft })
    setRes({ a, b })
    setBusy(false)
  }
  return (
    <>
      <Head title="Architecture" side={<div className="btns"><button type="button" className="ghost" disabled={!undo.length} onClick={() => { setDraft(undo[undo.length - 1]); setUndo(undo.slice(0, -1)) }}>Undo</button><button type="button" className="primary" disabled={!diff.length} onClick={() => l.configure(draft)}><Icon name="check" size={16} />{diff.length ? 'Apply to the live system' : 'Live'}</button></div>}>
        Add or remove parts, tune their settings, test the design, then apply it while traffic keeps flowing.
      </Head>
      <div className="presets">{PRESETS.map((p) => <button key={p.id} type="button" aria-pressed={p === preset} onClick={() => change(p.config)}><b>{p.name}</b><span>{p.blurb}</span></button>)}</div>
      <div className="cols wide top">
        <div className="stackv"><Panel className="stage">
          <div className="palette"><span>Add</span>{ADD.map((x) => <button key={x.label} type="button" disabled={!x.can(draft)} onClick={() => change(x.add(draft))}><Icon name={x.icon} size={16} />{x.label}</button>)}</div>
          <Topology nodes={nodes} snapshot={l.now} selected={picked} onSelect={(n) => setSel(n === picked ? null : n)} label="Draft architecture" />
          <p className="cap">{picked ? `Showing settings that affect ${nodeName(picked)}.` : 'Select a part to see only its settings.'} Numbers come from the live system, and parts marked “new” are not applied yet.</p>
        </Panel>
      <div className="cols even">
        <Panel title={diff.length ? 'Changes waiting to be applied' : 'Configuration'} side={diff.length ? <button type="button" className="link" onClick={() => change(l.config)}>Discard</button> : undefined}>
          <pre className="yaml" tabIndex={0}>{(Object.keys(CONFIG_LABELS) as (keyof Config)[]).map((k) => {
            const y = (v: Config[keyof Config]) => `${k.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase())}: ${v}\n`
            return l.config[k] === draft[k] ? <span key={k}>{`  ${y(draft[k])}`}</span> : <span key={k}><del>{`- ${y(l.config[k])}`}</del><ins>{`+ ${y(draft[k])}`}</ins></span>
          })}</pre>
        </Panel>
        <Panel title="Test before you apply" side={<button type="button" className="ghost sm" disabled={busy || !diff.length} onClick={test}>{busy ? 'Testing…' : 'Run both designs'}</button>}>
          {res ? <><p className="lead">{headline(res.a, res.b)}.</p><CompareTable a={res.a} b={res.b} rows={compare(res.a, res.b)} /></>
            : <p className="quiet">{diff.length ? `Runs a minute of the current live traffic (${l.workload.rps} req/s) through both designs.` : 'Change something first. Then this runs the same minute of traffic through both designs and shows the trade-off.'}</p>}
        </Panel>
      </div></div>
        <Panel title={picked ? nodeName(picked) : 'All settings'} side={picked ? <button type="button" className="link" onClick={() => setSel(null)}>Show all</button> : undefined} className="insp">
          <ConfigForm id="build" value={draft} base={l.config} focus={picked} onChange={change} />
          {rm && <button type="button" className="ghost danger" onClick={() => change(rm.next)}>{rm.label}</button>}
        </Panel>
      </div>
      <Panel title="What the model assumes">
        <p className="lead">Everything runs in your browser. No real Redis or PostgreSQL is involved, and the timings below are chosen to be plausible, not measured.</p>
        <dl className="rows two">{([['API processor time', `${MODEL.cpuBefore + MODEL.cpuAfter} ms on ${MODEL.cpuCores} cores`], ['Cache lookup', `${MODEL.cacheOp} ms`], ['Database read', `${MODEL.dbRead} ms`], ['Database write', `${MODEL.dbWrite} ms`], ['Work after an order', `${MODEL.orderWork} ms`], ['Jobs per worker at once', String(MODEL.workerSlots)], ['Client patience', `${MODEL.clientTimeout} ms`], ['Health checks', 'every 1 s, 2 failures to remove'], ['Catalogue size', `${num(MODEL.items)} items, a few very popular`], ['Live recording', 'last 5 minutes']] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      </Panel>
    </>
  )
}

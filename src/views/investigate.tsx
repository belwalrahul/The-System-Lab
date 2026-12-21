import { useEffect, useMemo, useRef, useState } from 'react'
import { nodeName, nodesFor } from '../engine/config'
import { compare, configDiff, headline, hypotheses, observations, recovery, toMarkdown, type Row } from '../engine/report'
import { snapshotAt } from '../engine/run'
import { faultText } from '../engine/sim'
import type { Run } from '../engine/types'
import { CHALLENGES, lab, useLab } from '../lab'
import { go } from '../nav'
import { Chart } from '../ui/Chart'
import { clock, ms, num, pct } from '../ui/format'
import { Icon } from '../ui/icons'
import { ConfigForm, Events, Head, NodeDetails, Panel, Seg, Vitals } from '../ui/parts'
import { Topology } from '../ui/Topology'
import { liveTraffic, order } from './observe'

export function CompareTable({ a, b, rows }: { a: Run; b: Run; rows: Row[] }) {
  return (
    <div className="scroll"><table>
      <thead><tr><th scope="col">Metric</th><th scope="col">{a.spec.name}</th><th scope="col">{b.spec.name}</th><th scope="col">Change</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.label}><th scope="row">{r.label}</th><td>{r.a}</td><td>{r.b}</td><td className={r.better === null ? '' : r.better ? 'good' : 'bad'}>{r.change}{r.better !== null && <span className="sr"> ({r.better ? 'better' : 'worse'})</span>}</td></tr>)}</tbody>
    </table></div>
  )
}

const METRICS = [{ v: 'p95', l: 'p95 latency' }, { v: 'err', l: 'Errors' }, { v: 'ok', l: 'Throughput' }, { v: 'backlog', l: 'Backlog' }] as const
type Metric = (typeof METRICS)[number]['v']

export function IncidentReplay() {
  const l = useLab()
  const [src, setSrc] = useState(() => (l.focus.t !== undefined ? l.focus.rec : l.runs[1]?.id ?? 'live'))
  // Freeze the live recording on open, so replaying never chases new data.
  const rec = useMemo(() => {
    const r = lab.recording(src)
    return { ...r, snapshots: [...r.snapshots], events: [...r.events], traces: [...r.traces], jobs: [...r.jobs] }
  }, [src])
  const first = rec.snapshots[0]?.t ?? 0
  const end = rec.snapshots[rec.snapshots.length - 1]?.t ?? 1000
  const firstBad = rec.events.find((e) => e.type === 'fault')?.t
  const begin = () => Math.min(end, Math.max(first, lab.focus.t !== undefined && lab.focus.rec === src ? lab.focus.t : (firstBad ?? first) - 3000))
  const [t, setT] = useState(begin)
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [metric, setMetric] = useState<Metric>('p95')
  const [sel, setSel] = useState('db')
  const clockRef = useRef(t)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => { const n = begin(); clockRef.current = n; setT(n); setPlaying(false) }, [rec])
  useEffect(() => { lab.focus = { ...lab.focus, t: undefined } }, [])
  useEffect(() => {
    if (!playing) return
    let raf = 0
    let last = performance.now()
    let drawn = 0
    const tick = (w: number) => {
      clockRef.current = Math.min(end, clockRef.current + Math.min(100, w - last) * speed)
      last = w
      if (w - drawn > 120) { drawn = w; setT(clockRef.current) }
      if (clockRef.current >= end) { setT(end); return setPlaying(false) }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, speed, end])
  const jump = (x: number) => { clockRef.current = Math.min(end, Math.max(first, x)); setT(clockRef.current) }

  const snap = snapshotAt(rec, t)
  const nodes = snap ? order(Object.keys(snap.nodes)) : nodesFor(rec.spec.config)
  const id = nodes.includes(sel) ? sel : 'db'
  const events = rec.events
  const idx = events.findLastIndex((e) => e.t <= t)
  useEffect(() => {
    const box = list.current
    const li = box?.querySelectorAll('li')[idx] as HTMLElement | undefined
    if (box && li) box.scrollTop = li.offsetTop - box.offsetTop - box.clientHeight / 2
  }, [idx])
  const near = rec.traces.filter((x) => x.end <= t + 500 && x.end > t - 1500).sort((a, b) => b.status - a.status || b.end - b.start - (a.end - a.start)).slice(0, 6)
  const val = (s: (typeof rec.snapshots)[number]) => (metric === 'p95' ? s.p95 : metric === 'err' ? s.errorRate : metric === 'ok' ? s.ok : s.backlog)
  const bands = faultBands(rec.events, end)
  return (
    <>
      <Head title="Incident replay" side={<label className="inline">Recording <select id="replay-src" value={src} onChange={(e) => setSrc(e.target.value)}><option value="live">Live system, last 5 minutes</option>{l.runs.map((r) => <option key={r.id} value={r.id}>{r.spec.name}</option>)}</select></label>}>
        Rewind a failure and step through it. This plays back a recording, so no new requests are sent.
      </Head>
      <Panel>
        <div className="deck">
          <button type="button" className="primary round" aria-label={playing ? 'Pause' : 'Play'} onClick={() => { if (!playing && t >= end) jump(first); setPlaying(!playing) }}><Icon name={playing ? 'pause' : 'play'} /></button>
          <output>{clock(t)}<span> of {clock(end)}</span></output>
          <button type="button" className="ghost sm" disabled={idx < 0} onClick={() => { const e = events.findLast((x) => x.t < t - 50); if (e) jump(e.t) }}>Previous event</button>
          <button type="button" className="ghost sm" disabled={idx >= events.length - 1} onClick={() => { const e = events.find((x) => x.t > t + 1); if (e) jump(e.t) }}>Next event</button>
          <Seg label="Playback speed" value={speed} options={[0.5, 1, 2, 5].map((v) => ({ v, l: `${v}×` }))} onChange={setSpeed} />
          <Seg label="Metric" value={metric} options={[...METRICS]} onChange={setMetric} />
        </div>
        <Chart title={METRICS.find((m) => m.v === metric)!.l} height={150} cursor={t} onPick={jump} bands={bands} minMax={metric === 'err' ? 0.05 : 1} marks={events.map((e) => ({ t: e.t, level: e.level }))}
          fmt={metric === 'p95' ? ms : metric === 'err' ? (n) => pct(n) : num} series={[{ name: METRICS.find((m) => m.v === metric)!.l, color: 'var(--cyan)', points: rec.snapshots.map((s) => [s.t, val(s)]) }]} />
        <input id="replay-pos" className="scrub" type="range" aria-label="Position in the recording" aria-valuetext={clock(t)} min={first} max={end} step={1000} value={t} style={{ '--f': `${((t - first) / Math.max(1, end - first)) * 100}%` } as React.CSSProperties} onChange={(e) => jump(Number(e.target.value))} />
      </Panel>
      <div className="cols wide">
        <Panel className="stage"><Topology nodes={nodes} snapshot={snap} selected={id} onSelect={setSel} traffic={{ rec: () => rec, now: () => clockRef.current }} label={`Topology at ${clock(t)}`} /><p className="cap">The system as it was at {clock(t)}.</p></Panel>
        <Panel className="insp"><NodeDetails id={id} snapshot={snap} config={rec.spec.config} /></Panel>
      </div>
      <Vitals rec={rec} at={t} />
      <div className="cols even">
        <Panel title="Events"><div className="tall" ref={list}><Events events={events} now={t} limit={400} onPick={(e) => jump(e.t)} empty="Nothing went wrong in this recording. Choose another, or break something in the chaos lab first." /></div></Panel>
        <Panel title={`Requests around ${clock(t)}`}>{near.length ? <ul className="reqs">{near.map((x) => <li key={x.id}><button type="button" onClick={() => go('requests', { rec: src, trace: x.id })}><span className={x.status >= 500 ? 'bad' : ''}>{x.status}</span><b>{x.method} {x.path}</b><span>{ms(x.end - x.start)}</span></button></li>)}</ul> : <p className="quiet">No sampled requests finished at this moment.</p>}</Panel>
      </div>
    </>
  )
}

function faultBands(events: { t: number; type: string; level: string; text: string }[], end: number) {
  return events.filter((e) => e.type === 'fault' && e.level === 'bad').map((e) => ({
    from: e.t, label: e.text, to: events.find((x) => x.t >= e.t && x.text === `Fault removed: ${e.text}`)?.t ?? end,
  }))
}

type Downloads = { save(f: { filename: string; data: Blob }): Promise<unknown> }
/** claude.ai pages need its download capability. Everywhere else a normal link works. */
async function save(filename: string, text: string) {
  const data = new Blob([text], { type: 'text/markdown' })
  const host = (window as { claude?: { use?(n: string): Promise<Downloads | null> } }).claude
  if (host?.use) {
    const d = await host.use('downloads')
    if (!d) throw new Error('unavailable')
    return void (await d.save({ filename, data }))
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(data)
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

export function Reports() {
  const l = useLab()
  const [a, setA] = useState<string>()
  const [b, setB] = useState<string>()
  const [note, setNote] = useState('')
  const A = l.runs.find((r) => r.id === a) ?? l.runs[1] ?? l.runs[0]
  const B = l.runs.find((r) => r.id === b) ?? l.runs[2] ?? l.runs.find((r) => r !== A)
  if (!A || !B || l.preparing) return <><Head title="Reports">Compare two finished runs.</Head><Panel><p className="quiet">Preparing the first runs…</p></Panel></>
  const diff = configDiff(A.spec.config, B.spec.config)
  const wdiff = JSON.stringify(A.spec.workload) !== JSON.stringify(B.spec.workload)
  const tell = (s: string) => { setNote(s); setTimeout(() => setNote(''), 4000) }
  const series = (f: (s: Run['snapshots'][number]) => number | null) => [A, B].map((r, i) => ({ name: r.spec.name, color: i ? 'var(--cyan)' : 'var(--base)', dash: !i, points: r.snapshots.map((s) => [s.t, f(s)] as [number, number | null]) }))
  const bands = [...A.spec.faults, ...B.spec.faults].slice(0, 1).map((f) => ({ from: f.atS * 1000, to: (f.atS + f.durationS) * 1000, label: faultText(f) }))
  const opt = l.runs.map((r) => <option key={r.id} value={r.id}>{r.spec.name}</option>)
  return (
    <>
      <Head title="Reports" side={<div className="btns">
        <button type="button" className="ghost" onClick={() => navigator.clipboard.writeText(toMarkdown(A, B)).then(() => tell('Copied'), () => tell('Copying was blocked'))}>Copy as Markdown</button>
        <button type="button" className="primary" onClick={() => save('system-lab-report.md', toMarkdown(A, B)).then(() => tell('Report saved'), () => tell('Download was not allowed. Copy it instead.'))}>Download report</button>
        <span className="note" role="status">{note}</span></div>}>
        What changed, what was observed, and what still needs proving.
      </Head>
      <div className="pickers"><label htmlFor="rep-a">Compare<select id="rep-a" value={A.id} onChange={(e) => setA(e.target.value)}>{opt}</select></label><label htmlFor="rep-b">with<select id="rep-b" value={B.id} onChange={(e) => setB(e.target.value)}>{opt}</select></label></div>
      <Panel className="hero"><p className="finding">{headline(A, B)}.</p>
        <Chart title="Error rate" series={series((s) => s.errorRate)} fmt={(n) => pct(n)} bands={bands} minMax={0.05} height={210} />
        <div className="cols even"><Chart title="p95 latency of successful responses" series={series((s) => s.p95)} fmt={ms} bands={bands} height={170} /><Chart title="Calls reaching PostgreSQL per second" series={series((s) => s.nodes.db?.rps ?? null)} fmt={num} bands={bands} height={170} /></div></Panel>
      <div className="cols even">
        <Panel title="Results"><CompareTable a={A} b={B} rows={compare(A, B)} /></Panel>
        <Panel title="What was different">
          {diff.length ? <ul className="diff">{diff.map((d) => <li key={d.key}><span>{d.label}</span><del>{d.from}</del><ins>{d.to}</ins></li>)}</ul> : <p className="quiet">Both runs used the same configuration.</p>}
          {wdiff && <p className="cap warn">The traffic was different too: {A.spec.workload.rps} req/s {A.spec.workload.shape} against {B.spec.workload.rps} req/s {B.spec.workload.shape}. Treat this comparison with care.</p>}
          {[A, B].map((r) => <p key={r.id} className="cap">{r.spec.name}: {r.spec.faults.length ? r.spec.faults.map((f) => `${faultText(f)} from ${clock(f.atS * 1000)} for ${f.durationS} s`).join('; ') : 'no failure injected'}. {num(r.summary.requests)} requests, seed {r.spec.seed}.</p>)}
        </Panel>
      </div>
      <div className="cols even">{[A, B].map((r, i) => <Evidence key={i + r.id} run={r} />)}</div>
    </>
  )
}

function Evidence({ run }: { run: Run }) {
  const rec = recovery(run)
  const h = hypotheses(run)
  const worst = run.traces.reduce<(typeof run.traces)[number] | undefined>((a, t) => (!a || (t.status >= 500 ? 1e6 : 0) + t.end - t.start > (a.status >= 500 ? 1e6 : 0) + a.end - a.start ? t : a), undefined)
  return (
    <Panel title={run.spec.name}>
      {rec && <ol className="recov">
        <li><b>{clock(rec.faultAt)}</b>Failure begins</li>
        <li><b>{rec.detectedAt === null ? 'Never' : clock(rec.detectedAt)}</b>System notices</li>
        <li><b>{clock(rec.clearedAt)}</b>Failure ends</li>
        <li className={rec.recoveredAt === null ? 'bad' : 'good'}><b>{rec.recoveredAt === null ? 'Not yet' : clock(rec.recoveredAt)}</b>Back to normal</li>
      </ol>}
      <h3>Observed</h3>
      <ul className="obs">{observations(run).map((o) => <li key={o.text}>{o.text} {o.at.map((t) => <button key={t} type="button" className="link" onClick={() => go('replay', { rec: run.id, t })}>See {clock(t)}</button>)}</li>)}</ul>
      <h3>Hypotheses</h3>
      {h.length ? <ul className="hyp">{h.map((x) => <li key={x.text}><b>{x.text}</b> {x.because}<span>To test it: {x.test}</span></li>)}</ul> : <p className="quiet">{run.summary.errorRate > 0.005 ? 'Some requests failed, but nothing here matches a known pattern. Replay it to look closer.' : 'Nothing in this run needs explaining.'}</p>}
      {worst && <button type="button" className="ghost" onClick={() => go('requests', { rec: run.id, trace: worst.id })}>Inspect the {worst.status >= 500 ? 'slowest failed' : 'slowest'} request</button>}
    </Panel>
  )
}

export function Challenges() {
  const l = useLab()
  const [sel, setSel] = useState('db')
  const [hints, setHints] = useState(0)
  const c = l.challenge
  if (!c) return (
    <>
      <Head title="Challenges" side={<span className="quiet">{l.solved.length} of {CHALLENGES.length} solved</span>}>Each one hands you a system in trouble. Traffic keeps coming while you change the architecture.</Head>
      <ul className="chals">{CHALLENGES.map((x) => <li key={x.id} className={l.solved.includes(x.id) ? 'done' : ''}><span className="lvl">{x.level}{l.solved.includes(x.id) ? ', solved' : ''}</span><h2>{x.title}</h2><p>{x.story}</p><p className="goal">{x.goal}</p><button type="button" className="primary" onClick={() => { setHints(0); l.startChallenge(x) }}>{l.solved.includes(x.id) ? 'Play again' : 'Start'}</button></li>)}</ul>
      <p className="quiet">Starting a challenge replaces the live system. Your finished runs are kept.</p>
    </>
  )
  const nodes = nodesFor(l.config)
  const id = nodes.includes(sel) ? sel : 'db'
  return (
    <>
      <Head title={c.def.title} side={<button type="button" className="ghost" onClick={() => l.leaveChallenge()}>Leave challenge</button>}>{c.def.story}</Head>
      <div className={`mission ${c.solved ? 'done' : ''}`} role="status">
        <p>{c.solved ? <><b>Solved.</b> {c.def.lesson}</> : <><b>Goal:</b> {c.def.goal}</>}</p>
        {!c.solved && <div className="prog"><i style={{ width: `${(c.streak / c.def.holdS) * 100}%` }} /><span>{c.streak ? `${c.streak} of ${c.def.holdS} s` : 'Not there yet'}</span></div>}
        {c.solved && <button type="button" className="primary" onClick={() => { const n = CHALLENGES[(CHALLENGES.indexOf(c.def) + 1) % CHALLENGES.length]; setHints(0); l.startChallenge(n) }}>Next challenge</button>}
      </div>
      <div className="cols wide">
        <div className="stackv"><Panel className="stage"><Topology nodes={nodes} snapshot={l.now} selected={id} onSelect={setSel} traffic={liveTraffic} label="Challenge system" /></Panel><Vitals rec={l.live} />
          <Panel title="Hints" side={hints < c.def.hints.length ? <button type="button" className="link" onClick={() => setHints(hints + 1)}>Show {hints ? 'another' : 'a'} hint</button> : undefined}>{hints ? <ol className="hints">{c.def.hints.slice(0, hints).map((h) => <li key={h}>{h}</li>)}</ol> : <p className="quiet">Try it first. {nodeName(id)} is selected, and you can click any other part to see what it is struggling with.</p>}</Panel></div>
        <div className="stackv"><Panel title="Change the system"><p className="cap">Changes apply at once.</p><ConfigForm id="chal" value={l.config} base={c.def.config} onChange={(x) => l.configure(x)} /></Panel>
          <Panel className="insp"><NodeDetails id={id} snapshot={l.now} config={l.config} /></Panel></div>
      </div>
    </>
  )
}

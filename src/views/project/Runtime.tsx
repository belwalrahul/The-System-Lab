import { useMemo, useState } from 'react'
import agentSource from '../../../agent/system_lab_agent.py?raw'
import { groups, routeOf, stats, summarise, type Capture, type Result, type RtTrace } from '../../analyze/runtime'
import type { Project } from '../../analyze/types'
import { go } from '../../nav'
import { store, useProject } from '../../projectStore'
import { saveFile } from '../../ui/save'
import { ms, num, pct } from '../../ui/format'
import { Icon } from '../../ui/icons'
import { Head, Panel, Seg, Slider } from '../../ui/parts'
import { Copy, Need, Src } from './bits'

const SNIPPET = (origin: string) => `# settings, for local use only
MIDDLEWARE.insert(0, "system_lab_agent.SystemLabMiddleware")
SYSTEM_LAB_ORIGINS = ["${origin}"]
SYSTEM_LAB_CONTROLS = True  # optional, allows experiments`

const nice = (x: string) => ({ postgresql: 'PostgreSQL', mysql: 'MySQL', sqlite: 'SQLite', oracle: 'Oracle', RedisCache: 'Redis', LocMemCache: 'an in-process cache', DummyCache: 'a dummy cache' })[x] ?? x
const queries = (n: number) => (n === 1 ? '1 query' : `${n.toFixed(n % 1 ? 1 : 0)} queries`)

function Connect() {
  const s = useProject()
  const [url, setUrl] = useState('http://127.0.0.1:8000')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const django = s.project?.frameworks.some((f) => f.name === 'Django')
  const file = async (f?: File) => { if (!f) return; try { s.loadRecording(await f.text()); setErr('') } catch (e) { setErr((e as Error).message) } }
  return (
    <Panel title={s.runtime ? 'Connect another instance' : 'Connect the running project'}>
      {!django && <p className="cap warn">The agent works with Django for now. This project does not seem to use it, so only the other screens apply.</p>}
      <ol className="steps">
        <li><span>Save the agent next to manage.py.</span><button type="button" className="ghost sm" onClick={() => void saveFile('system_lab_agent.py', agentSource).catch(() => setErr('The download was not allowed. The file is also in the agent folder of the repository.'))}>Download system_lab_agent.py</button></li>
        <li><span>Add this to your local settings.</span><pre className="codeb">{SNIPPET(location.origin)}</pre><Copy text={SNIPPET(location.origin)} /></li>
        <li><span>Start the project, then connect.</span><form className="btns" onSubmit={async (e) => { e.preventDefault(); setBusy(true); setErr(''); try { await s.connect(url) } catch (x) { setErr((x as Error).message) } setBusy(false) }}><input id="rt-url" type="text" aria-label="Address of the local project" value={url} onChange={(e) => setUrl(e.target.value)} /><button type="submit" className="primary" disabled={busy}>{busy ? 'Connecting' : 'Connect'}</button></form></li>
      </ol>
      {err && <p className="alert" role="alert">{err}</p>}
      <p className="cap">The agent answers only to this computer and only while DEBUG is on. It records SQL without values.</p>
      <label className="filebtn ghost" htmlFor="rt-file">Open a recording instead<input id="rt-file" type="file" accept=".json" onChange={(e) => { void file(e.target.files?.[0]); e.target.value = '' }} /></label>
    </Panel>
  )
}

export function Runtime() {
  const s = useProject()
  const p = s.project
  const [pickView, setView] = useState('')
  if (!p) return <><Head title="Runtime">Watch real requests pass through the code.</Head><Need what="Runtime data is matched to the routes and lines of an opened project." /></>
  const d = s.runtime
  if (!d) return <><Head title="Runtime">Optional. Connect a project running on this computer to see real requests next to the code that handles them.</Head>{s.error && <p className="alert" role="alert">{s.error}</p>}<Connect /></>
  const all = [...d.traces].reverse()
  const views = [...new Set(d.traces.map((t) => `${t.method} ${t.view}`))].map((k) => { const t = d.traces.filter((x) => `${x.method} ${x.view}` === k); return { k, t, r: routeOf(p, t[0]), st: stats(t.map(summarise)) } }).sort((a, b) => (b.st.p95 ?? 0) - (a.st.p95 ?? 0))
  const list = all.filter((t) => !pickView || `${t.method} ${t.view}` === pickView)
  const cur = d.traces.find((t) => t.id === s.trace) ?? d.captures.map((c) => c.trace).find((t) => t.id === s.trace) ?? list[0]
  const st = stats(d.traces.map(summarise))
  return (
    <>
      <Head title="Runtime" side={<div className="btns"><span className={`mode ${s.waiting ? 'off' : s.mode}`}>{s.waiting ? 'Waiting for your project' : s.mode === 'live' ? 'Live' : 'Recorded'}</span>{s.mode === 'live' && <button type="button" className="ghost" onClick={() => s.disconnect()}>Disconnect</button>}<button type="button" className="ghost" onClick={() => void saveFile(`${p.name}.recording.json`, s.recording()).catch(() => s.set({ error: 'The download was not allowed.' }))}>Save recording</button></div>}>
        {d.info.framework} on Python {d.info.python}, {Object.values(d.info.databases).map(nice).join(', ')}{Object.values(d.info.caches).length ? ` and ${Object.values(d.info.caches).map(nice).join(', ')}` : ''}. {s.mode === 'live' ? `Listening to ${s.agent?.base}.` : d.recordedAt ? `Recorded ${new Date(d.recordedAt * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.` : ''}
      </Head>
      {s.error && <p className="alert" role="alert">{s.error}</p>}
      <dl className="vitals plain"><div><dt>Requests</dt><dd>{num(d.traces.length)}</dd></div><div><dt>p50</dt><dd>{ms(st.p50)}</dd></div><div><dt>p95</dt><dd>{ms(st.p95)}</dd></div><div className={st.errors ? 'bad' : ''}><dt>Server errors</dt><dd>{pct(st.errors, 1)}</dd></div><div><dt>Cache hits</dt><dd>{pct(st.hitRate)}</dd></div></dl>
      {!d.traces.length ? <Panel><p className="quiet">Connected. Use your project in another tab and its requests will appear here.</p></Panel> : <div className="cols list">
        <div className="stackv">
          <Panel title="Endpoints, slowest first"><ul className="eps"><li><button type="button" aria-pressed={!pickView} onClick={() => setView('')}><b>All endpoints</b><span>{num(d.traces.length)} requests</span></button></li>{views.map((v) => <li key={v.k}><button type="button" aria-pressed={pickView === v.k} onClick={() => { setView(v.k); s.set({ trace: null }) }}><b>{v.r ? `${v.t[0].method} ${v.r.path}` : `${v.t[0].method} ${v.t[0].path}`}</b><span>{ms(v.st.p50)}, {queries(v.st.queries)}{v.st.errors ? `, ${pct(v.st.errors)} errors` : ''}{!v.r ? ', not matched to code' : ''}</span></button></li>)}</ul></Panel>
          <Panel title="Requests"><ul className="reqs">{list.slice(0, 80).map((t) => <li key={t.id}><button type="button" aria-pressed={t === cur} onClick={() => s.set({ trace: t.id })}><span className={t.status >= 500 ? 'bad' : t.status >= 400 ? 'warn' : ''}>{t.status}</span><b>{t.method} {t.path}</b><span>{ms(t.ms)}</span></button></li>)}</ul></Panel>
        </div>
        {cur && <TraceView p={p} t={cur} />}
      </div>}
      <details className="more"><summary>Connect or open something else</summary><Connect /></details>
    </>
  )
}

const LANE = { db: 'Database', cache: 'Cache', http: 'HTTP' }
function TraceView({ p, t }: { p: Project; t: RtTrace }) {
  const g = useMemo(() => groups(t), [t])
  const r = routeOf(p, t)
  const db = t.spans.filter((x) => x.kind === 'db')
  const busy = t.spans.reduce((a, x) => a + x.ms, 0)
  const max = Math.max(t.ms, 0.1)
  return (
    <div className="stackv">
      <Panel title={`${t.method} ${t.path}`} side={<span className={t.status >= 500 ? 'bad' : 'quiet'}>{t.status}{t.error ? `, ${t.error}` : ''}</span>}>
        <p className="lead">Took {ms(t.ms)}. {db.length ? `${db.length} ${db.length === 1 ? 'query' : 'queries'} used ${ms(db.reduce((a, x) => a + x.ms, 0))}. ` : 'No database queries. '}{busy < t.ms * 0.98 ? `${busy < t.ms * 0.05 ? 'Nearly all of it' : `The remaining ${ms(t.ms - busy)}`} was spent in Python or in calls the agent does not record.` : ''}</p>
        <div className="wf rt">
          <div className="wfr"><span className="wfn"><b>{r ? 'View' : 'Request'}</b>{t.view || t.path}</span><span className="wfb"><i style={{ left: 0, width: '100%' }} className="whole" /><em style={{ left: 8 }}>{ms(t.ms)}</em></span></div>
          {g.map((x, i) => { const left = (x.span.start / max) * 100; const w = Math.max(0.5, ((x.end - x.span.start) / max) * 100); const bad = !!x.span.error; return <div key={i} className="wfr"><span className="wfn"><b>{LANE[x.span.kind]}{x.count > 1 ? ` ×${x.count}` : ''}</b><code>{x.span.name}</code>{x.span.caller && <Src loc={x.span.caller} />}</span><span className="wfb"><i className={bad ? 'bad' : x.count >= 5 ? 'miss' : x.span.kind === 'cache' ? 'hit' : ''} style={{ left: `${Math.min(99, left)}%`, width: `${Math.min(100 - left, w)}%` }} /><em style={left + w > 60 ? { right: `${Math.max(1, 101 - left)}%` } : { left: `${left + w + 1}%` }}>{ms(x.ms)}{x.span.hit === true ? ' · Hit' : x.span.hit === false ? ' · Miss' : ''}{bad ? ` · ${x.span.error}` : ''}</em></span></div> })}
        </div>
        {g.some((x) => x.count >= 5) && <p className="cap">Amber rows are the same statement sent again and again from one line. Their bar spans the first to the last, and the time is their sum.</p>}
        <div className="btns">{r && <button type="button" className="ghost" onClick={() => { store.set({ route: r.id }); go('api') }}>Compare with the code path</button>}</div>
      </Panel>
    </div>
  )
}

const CONTROLS = [
  { v: '', l: 'As it is', about: 'No interference. Use it for a baseline, or again after you change the code.' },
  { v: 'cache=off', l: 'Skip the cache', about: 'Every cache read misses and nothing is stored, for these requests only.' },
  { v: 'cache=down', l: 'Cache outage', about: 'Every cache call fails, as if the server were gone.' },
  { v: 'db-delay', l: 'Slow database', about: 'Every query waits a little longer.' },
]
const describe = (c: string) => (c === 'cache=off' ? 'cache skipped' : c === 'cache=down' ? 'cache outage' : c.startsWith('db-delay=') ? `database ${c.slice(9)} ms slower` : 'no interference')

export function Trials() {
  const s = useProject()
  const p = s.project
  const d = s.runtime
  const [a, setA] = useState('')
  const [b, setB] = useState('')
  if (!p) return <><Head title="Experiments">Measure a change on your own project.</Head><Need what="Experiments run against a project connected under Runtime." /></>
  const caps = d?.captures ?? []
  const A = caps.find((c) => c.id === a) ?? caps[0]
  const B = caps.find((c) => c.id === b) ?? caps.filter((c) => c !== A && c.path === A?.path)[0] ?? caps[1]
  return (
    <>
      <Head title="Experiments" side={<span className={`mode ${s.waiting ? 'off' : s.mode ?? 'off'}`}>{s.waiting ? 'Waiting for your project' : s.mode === 'live' ? 'Live' : s.mode === 'recorded' ? 'Recorded' : 'Not connected'}</span>}>Send the same requests twice, change one thing in between, and compare what was measured.</Head>
      {A && B && A !== B && <Compare a={A} b={B} caps={caps} onA={setA} onB={setB} />}
      <div className="cols even">
        {s.agent && d ? <RunTrial paths={[...new Map(d.traces.filter((t) => t.method === 'GET' && t.status < 400).map((t) => [t.path, t])).values()]} controls={d.info.controls} onDone={(c) => { if (!A) setA(c.id); else setB(c.id) }} /> : <Panel title="Run your own"><p>Experiments send real requests, so they need a live connection.</p><p className="quiet">{caps.length ? 'The runs below were recorded earlier. ' : ''}Connect your project under Runtime first.</p><div><button type="button" className="ghost" onClick={() => go('runtime')}>Go to Runtime</button></div></Panel>}
        <Panel title="Runs">{caps.length ? <ul className="runs">{caps.map((c) => { const x = stats(c.results); return <li key={c.id}><div><b>{c.name}</b><span>{x.n} requests to {c.path}, {describe(c.control)}. p50 {ms(x.p50)}, {queries(x.queries)}</span></div><button type="button" aria-pressed={c === A} onClick={() => setA(c.id)}>Before</button><button type="button" aria-pressed={c === B} onClick={() => setB(c.id)}>After</button></li> })}</ul> : <p className="quiet">No runs yet.</p>}</Panel>
      </div>
      <Panel title="What keeps this safe"><p className="lead">Only GET requests are sent, only to this computer, at most 200 per run and 8 at a time. Interference applies to the experiment’s own requests, so your other tabs are unaffected and there is nothing to undo. Stopping services, writing data and load testing are not offered on purpose.</p></Panel>
    </>
  )
}

function RunTrial({ paths, controls, onDone }: { paths: RtTrace[]; controls: boolean; onDone: (c: Capture) => void }) {
  const s = useProject()
  const [path, setPath] = useState('')
  const [ctl, setCtl] = useState('')
  const [delay, setDelay] = useState(10)
  const [n, setN] = useState(60)
  const [par, setPar] = useState(2)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<number | null>(null)
  const [err, setErr] = useState('')
  const [stop, setStop] = useState<AbortController | null>(null)
  const t = paths.find((x) => x.path === path) ?? paths[0]
  if (!t) return <Panel title="Run your own"><p className="quiet">Open a page of your project that uses a GET request. Any path seen under Runtime can then be measured here.</p></Panel>
  const control = ctl === 'db-delay' ? `db-delay=${delay}` : ctl
  const run = async () => {
    const c = new AbortController()
    setStop(c); setBusy(0); setErr('')
    try { const cap = await s.agent!.experiment({ name: name.trim() || `${t.path}, ${describe(control)}`, path: t.path, route: t.route ?? t.path, control, requests: n, concurrency: par }, setBusy, c.signal); s.addCapture(cap); onDone(cap) }
    catch (e) { if (!c.signal.aborted) setErr(e instanceof TypeError ? 'The requests were blocked. The endpoint may redirect, or this page may be missing from SYSTEM_LAB_ORIGINS.' : (e as Error).message) }
    setBusy(null); setStop(null)
  }
  return (
    <Panel title="Run your own">
      <label className="fieldv" htmlFor="tr-path">Endpoint<select id="tr-path" value={t.path} onChange={(e) => setPath(e.target.value)}>{paths.map((x) => <option key={x.path}>{x.path}</option>)}</select></label>
      <Seg label="Interference" value={ctl} onChange={setCtl} options={controls ? CONTROLS.map(({ v, l }) => ({ v, l })) : [{ v: '', l: 'As it is' }]} />
      <p className="cap">{controls ? CONTROLS.find((c) => c.v === ctl)!.about : 'Interference is switched off in the project. Set SYSTEM_LAB_CONTROLS = True to allow it.'}</p>
      {ctl === 'db-delay' && <Slider id="tr-delay" label="Added to every query" min={1} max={100} value={delay} show={`${delay} ms`} onChange={setDelay} />}
      <Slider id="tr-n" label="Requests" min={10} max={200} step={10} value={n} show={String(n)} onChange={setN} />
      <Slider id="tr-par" label="At the same time" min={1} max={8} value={par} show={String(par)} onChange={setPar} />
      <label className="fieldv" htmlFor="tr-name">Name<input id="tr-name" type="text" maxLength={80} placeholder={`${t.path}, ${describe(control)}`} value={name} onChange={(e) => setName(e.target.value)} /></label>
      {err && <p className="alert" role="alert">{err}</p>}
      <div className="btns"><button type="button" className="primary" disabled={busy !== null || s.waiting} onClick={run}><Icon name="play" size={16} />{busy !== null ? `Running ${Math.round(busy * 100)}%` : 'Run'}</button>{stop && <button type="button" className="ghost" onClick={() => stop.abort()}>Stop</button>}</div>
    </Panel>
  )
}

function Compare({ a, b, caps, onA, onB }: { a: Capture; b: Capture; caps: Capture[]; onA: (x: string) => void; onB: (x: string) => void }) {
  const x = stats(a.results)
  const y = stats(b.results)
  const top = Math.max(...[...a.results, ...b.results].map((r) => r.ms), 1)
  const [p, q] = [x.p50 ?? 0, y.p50 ?? 0]
  const speed = q > 0 && p / q >= 1.15 ? `${(p / q).toFixed(1)}× faster` : p > 0 && q / p >= 1.15 ? `${(q / p).toFixed(1)}× slower` : 'about as fast'
  const title = y.errors > x.errors + 0.01 ? `“${b.name}” failed ${pct(y.errors)} of its requests` : `“${b.name}” was ${speed}, with ${y.queries.toFixed(0)} ${Math.round(y.queries) === 1 ? 'query' : 'queries'} per request instead of ${x.queries.toFixed(0)}`
  const opt = caps.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)
  const rows: [string, string, string][] = [['Requests', num(x.n), num(y.n)], ['Median time', ms(x.p50), ms(y.p50)], ['p95 time', ms(x.p95), ms(y.p95)], ['Queries per request', x.queries.toFixed(1), y.queries.toFixed(1)], ['Database time per request', ms(x.dbMs), ms(y.dbMs)], ['Cache hits', pct(x.hitRate), pct(y.hitRate)], ['Server errors', pct(x.errors), pct(y.errors)]]
  return (
    <Panel className="hero">
      <div className="pickers"><label htmlFor="tr-a">Before<select id="tr-a" value={a.id} onChange={(e) => onA(e.target.value)}>{opt}</select></label><label htmlFor="tr-b">After<select id="tr-b" value={b.id} onChange={(e) => onB(e.target.value)}>{opt}</select></label></div>
      <p className="finding">{title}.</p>
      {a.path !== b.path && <p className="cap warn">These runs used different endpoints, so this is not a like-for-like comparison.</p>}
      <div className="strips" role="img" aria-label={`Response times. ${a.name}: median ${ms(x.p50)}. ${b.name}: median ${ms(y.p50)}.`}>
        {[{ c: a, s: x, k: 'base' }, { c: b, s: y, k: 'test' }].map(({ c, s: st, k }) => <div key={k} className={k}><span>{c.name}</span><Strip r={c.results} top={top} /><b className="med" style={{ left: `${((st.p50 ?? 0) / top) * 100}%` }}><em className={(st.p50 ?? 0) > top * 0.8 ? 'flip' : ''}>median {ms(st.p50)}</em></b></div>)}
        <div className="axis"><span>0 ms</span><span>{ms(top / 2)}</span><span>{ms(top)}</span></div>
      </div>
      <p className="cap">Each dot is one measured request. Timings come from one computer and vary from run to run. The query count does not.</p>
      <div className="scroll"><table><thead><tr><th>Measured</th><th>Before</th><th>After</th></tr></thead><tbody>{rows.map(([l, m, o]) => <tr key={l}><th scope="row">{l}</th><td>{m}</td><td>{o}</td></tr>)}</tbody></table></div>
    </Panel>
  )
}
/** Dots stacked where response times coincide, so the shape of the spread is visible. */
function Strip({ r, top }: { r: Result[]; top: number }) {
  const cols = new Map<number, number>()
  return <i className="strip">{r.map((x, i) => { const c = Math.round((x.ms / top) * 90); const n = cols.get(c) ?? 0; cols.set(c, n + 1); return <u key={i} className={x.status >= 500 ? 'bad' : ''} style={{ left: `${(c / 90) * 100}%`, bottom: `${Math.min(n, 11) * 7}px` }} /> })}</i>
}

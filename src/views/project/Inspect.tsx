import { useMemo, useState } from 'react'
import { stats, summarise, tracesOf, verdict } from '../../analyze/runtime'
import type { Finding, Project, Route } from '../../analyze/types'
import { go } from '../../nav'
import { useProject } from '../../projectStore'
import { ms, num } from '../../ui/format'
import { Head, Panel, Seg } from '../../ui/parts'
import { evidenceLabel, Excerpt, Need, openCode, Src } from './bits'
import { WORD } from './Map'

const STEP: Record<string, string> = { ...WORD, view: 'View', serializer: 'Serializer', service: 'Function', model: 'Model', task: 'Task', util: 'Helper', middleware: 'Middleware', permission: 'Access' }

export function ApiMap() {
  const s = useProject()
  const p = s.project
  const [q, setQ] = useState('')
  const [m, setM] = useState('all')
  const [cap, setCap] = useState(150)
  if (!p) return <><Head title="API map">Every endpoint, and the code behind it.</Head><Need what="Routes from Django, DRF, Flask and FastAPI are listed here." /></>
  const list = p.routes.filter((r) => (m === 'all' || (m === 'open' ? r.auth.source === 'none' : m === 'write' ? !/GET|ANY|WS/.test(r.method) : !/POST|PUT|PATCH|DELETE/.test(r.method))) && `${r.method} ${r.path} ${r.handler}`.toLowerCase().includes(q.trim().toLowerCase()))
  const r = list.find((x) => x.id === s.route) ?? list[0]
  return (
    <>
      <Head title="API map">{num(p.routes.length)} endpoints declared in the code. The path shown for each is what the code can reach, not a measured order.</Head>
      <div className="cols list">
        <Panel>
          <input id="api-search" type="text" placeholder="Search method, path or handler" aria-label="Search endpoints" value={q} onChange={(e) => setQ(e.target.value)} />
          <Seg label="Filter endpoints" value={m} onChange={setM} options={[{ v: 'all', l: 'All' }, { v: 'read', l: 'Reads' }, { v: 'write', l: 'Writes' }, { v: 'open', l: 'No access rule' }]} />
          {list.length ? <ul className="reqs routes">{list.slice(0, cap).map((x) => { const t = tracesOf(x, s.runtime); return <li key={x.id}><button type="button" aria-pressed={x === r} onClick={() => s.set({ route: x.id })}><span className={`m ${x.method}`}>{x.method}</span><b>{x.path}</b><span>{t.length ? ms(stats(t.map(summarise)).p50) : ''}</span></button></li> })}{list.length > cap && <li><button type="button" className="ghost" onClick={() => setCap(cap + 300)}>Show more of {num(list.length)}</button></li>}</ul> : <p className="quiet">No endpoint matches.</p>}
        </Panel>
        {r && <RouteDetail p={p} r={r} />}
      </div>
    </>
  )
}

function RouteDetail({ p, r }: { p: Project; r: Route }) {
  const s = useProject()
  const t = tracesOf(r, s.runtime)
  const st = stats(t.map(summarise))
  const finds = p.findings.filter((f) => f.check?.views.includes(r.runtime) || f.locs.some((l) => l.file === r.loc.file && l.line === r.loc.line))
  return (
    <div className="stackv">
      <Panel title={`${r.method} ${r.path}`} side={<span className="quiet">{r.framework}</span>}>
        {r.doc && <p>{r.doc}</p>}
        <ol className="flow">{r.steps.map((x, i) => <li key={i} className={x.certainty}><button type="button" disabled={!x.loc} onClick={() => x.loc && openCode(x.loc)}><span>{STEP[x.kind]}</span><b>{x.label}</b>{x.note && <em>{x.note}</em>}</button></li>)}</ol>
        <p className="cap">Solid steps were found in the code. Dashed ones come from configuration or are inferred.</p>
        <dl className="rows">
          <div><dt>Handler</dt><dd><Src loc={r.loc} /></dd></div>
          <div><dt>Declared in</dt><dd><Src loc={r.declared} /></dd></div>
          <div><dt>Access</dt><dd className={r.auth.source === 'none' ? 'warn' : ''}>{r.auth.text}{r.auth.loc && <> <Src loc={r.auth.loc} /></>}</dd></div>
        </dl>
        <div className="btns"><button type="button" className="ghost" onClick={() => { s.set({ comp: r.loc.file }); go('map') }}>Show on the map</button></div>
      </Panel>
      <div className="cols even">
        <Panel title="Request and response">{r.schema.length ? r.schema.slice(0, 5).map((x) => <div key={x.name}><h3>{x.name}</h3><p className="quiet">{x.role}: {x.fields.join(', ') || 'fields not listed'}</p><Src loc={x.loc} /></div>) : <p className="quiet">No serializer or schema was found for this endpoint.</p>}</Panel>
        <Panel title="Observed">{t.length ? <><dl className="rows"><div><dt>Recorded requests</dt><dd>{t.length}</dd></div><div><dt>p50 / p95</dt><dd>{ms(st.p50)} / {ms(st.p95)}</dd></div><div><dt>Queries per request</dt><dd>{st.queries.toFixed(st.queries % 1 ? 1 : 0)}</dd></div><div><dt>Server errors</dt><dd>{num(st.errors * t.length)}</dd></div></dl><button type="button" className="ghost" onClick={() => { s.set({ trace: t[t.length >> 1].id }); go('runtime') }}>See a recorded request</button></> : <p className="quiet">{s.runtime ? 'This endpoint was not called while recording.' : 'No runtime data. Connect the project under Runtime to measure it.'}</p>}</Panel>
      </div>
      {finds.length > 0 && <Panel title="Findings"><ul className="names">{finds.map((f) => <li key={f.id}><button type="button" className="link warn" onClick={() => { s.set({ finding: f.id }); go('findings') }}>{f.title}</button></li>)}</ul></Panel>}
    </div>
  )
}

export function Dependencies() {
  const s = useProject()
  const p = s.project
  const [q, setQ] = useState('')
  const [show, setShow] = useState('all')
  const rank = useMemo(() => {
    if (!p) return []
    const live = p.files.filter((f) => p.byId.has(f.path))
    const inn = new Map<string, Set<string>>()
    const out = new Map<string, Set<string>>()
    for (const i of p.imports) { if (!p.byId.has(i.from) || !p.byId.has(i.to)) continue; (inn.get(i.to) ?? inn.set(i.to, new Set()).get(i.to)!).add(i.from); (out.get(i.from) ?? out.set(i.from, new Set()).get(i.from)!).add(i.to) }
    return live.map((f) => ({ f, inn: [...(inn.get(f.path) ?? [])], out: [...(out.get(f.path) ?? [])] })).sort((a, b) => b.inn.length + b.out.length - a.inn.length - a.out.length)
  }, [p])
  if (!p) return <><Head title="Dependencies">What leans on what.</Head><Need what="Imports between modules, circular ones and packages are listed here." /></>
  const cur = rank.find((x) => x.f.path === s.comp) ?? rank[0]
  const most = Math.max(1, ...rank.map((x) => x.inn.length + x.out.length))
  const list = rank.filter((x) => x.f.module.toLowerCase().includes(q.trim().toLowerCase()))
  const loop = (a: string, b: string) => p.cycles.some((c) => c.includes(a) && c.includes(b))
  const col = (title: string, paths: string[], none: string) => <div><h3>{title}</h3>{paths.length ? <ul>{paths.slice(0, 30).map((x) => <li key={x}><button type="button" className={cur && loop(x, cur.f.path) ? 'loop' : ''} onClick={() => s.set({ comp: x })}>{p.files.find((f) => f.path === x)!.module}</button></li>)}{paths.length > 30 && <li className="quiet">and {paths.length - 30} more</li>}</ul> : <p className="quiet">{none}</p>}</div>
  const pk = p.deps.filter((d) => show === 'all' || d.status === show)
  return (
    <>
      <Head title="Dependencies">{num(p.imports.length)} imports between modules{p.cycles.length ? `, with ${p.cycles.length} circular group${p.cycles.length > 1 ? 's' : ''}` : ' and no circular ones'}.</Head>
      <div className="cols list">
        <Panel title="Most connected modules">
          <input id="dep-search" type="text" placeholder="Filter modules" aria-label="Filter modules" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul className="fan">{list.slice(0, 60).map((x) => <li key={x.f.path}><button type="button" aria-pressed={x === cur} onClick={() => s.set({ comp: x.f.path })}><span>{x.f.module}</span><i><b className="in" style={{ width: `${(x.inn.length / most) * 100}%` }} /><b className="out" style={{ width: `${(x.out.length / most) * 100}%` }} /></i><em>{x.inn.length} in, {x.out.length} out</em></button></li>)}</ul>
        </Panel>
        <div className="stackv">
          {cur && <Panel title={`Around ${cur.f.module}`} side={<button type="button" className="link" onClick={() => openCode({ file: cur.f.path, line: 1 })}>Read the code</button>}>
            <div className="around">{col('Imported by', cur.inn, 'Nothing imports it.')}<div className="mid"><b>{cur.f.module}</b><span>{num(cur.f.lines)} lines</span></div>{col('Imports', cur.out, 'It imports nothing from this project.')}</div>
            {p.cycles.some((c) => c.includes(cur.f.path)) && <p className="cap warn">Modules in amber are part of a circular import with this one.</p>}
          </Panel>}
          {p.cycles.length > 0 && <Panel title="Circular imports"><ul className="names">{p.cycles.slice(0, 12).map((c, i) => <li key={i}>{c.slice(0, 5).map((f, j) => <span key={f}>{j > 0 && ' ↔ '}<button type="button" className="link warn" onClick={() => s.set({ comp: f })}>{p.files.find((x) => x.path === f)!.module}</button></span>)}{c.length > 5 && ` and ${c.length - 5} more`}</li>)}</ul></Panel>}
          <Panel title="Packages" side={<Seg label="Filter packages" value={show} onChange={setShow} options={[{ v: 'all', l: 'All' }, { v: 'not seen', l: 'Not seen in use' }, { v: 'undeclared', l: 'Undeclared' }]} />}>
            {pk.length ? <div className="scroll"><table className="left"><thead><tr><th>Package</th><th>Version</th><th>Use</th></tr></thead><tbody>{pk.slice(0, 200).map((d) => <tr key={d.name}><th scope="row">{d.name}</th><td>{d.spec || 'any'}</td><td className="wraps"><span className={d.status === 'used' ? '' : 'warn'}>{d.status === 'used' ? (d.usedBy.length ? `${d.usedBy.length} file${d.usedBy.length > 1 ? 's' : ''}` : 'Configuration') : d.status === 'not seen' ? 'Not seen (uncertain)' : 'Undeclared'}</span>{d.status !== 'used' && d.note && <span className="quiet"> {d.note}</span>}</td></tr>)}</tbody></table></div> : <p className="quiet">None.</p>}
          </Panel>
        </div>
      </div>
    </>
  )
}

type Filter = 'all' | 'verified' | 'potential' | 'static' | 'open'
export function Findings() {
  const s = useProject()
  const p = s.project
  const [f, setF] = useState<Filter>('all')
  if (!p) return <><Head title="Findings">Problems worth a closer look, with the code that shows them.</Head><Need what="Each finding links to its source." /></>
  const rows = p.findings.map((x) => ({ x, v: verdict(x, s.runtime) }))
  const ok: Record<Filter, (r: (typeof rows)[number]) => boolean> = { all: () => true, verified: (r) => r.v?.state === 'verified', potential: (r) => r.x.evidence === 'potential' && r.v?.state !== 'verified', static: (r) => r.x.evidence === 'static', open: (r) => s.marks[r.x.id] !== 'acknowledged' }
  const list = rows.filter(ok[f])
  const cur = list.find((r) => r.x.id === s.finding) ?? list[0]
  const n = (k: Filter) => rows.filter(ok[k]).length
  const rules = [...new Set(list.map((r) => r.x.rule))]
  return (
    <>
      <Head title="Findings">These come from fixed rules, so they can miss problems and be wrong. “Suspected” means the code allows it. Only a recorded request can verify it.</Head>
      <div className="cols list">
        <Panel>
          <Seg label="Filter findings" value={f} onChange={setF} options={[{ v: 'all', l: `All ${n('all')}` }, { v: 'verified', l: `Verified ${n('verified')}` }, { v: 'potential', l: `Suspected ${n('potential')}` }, { v: 'static', l: `Seen in code ${n('static')}` }, { v: 'open', l: `To do ${n('open')}` }]} />
          <div className="tall long">{rules.map((rule) => <details key={rule} open={rules.length < 12 || cur?.x.rule === rule} className="rule"><summary>{rule} ({list.filter((r) => r.x.rule === rule).length})</summary><ul className="finds">{list.filter((r) => r.x.rule === rule).slice(0, 80).map(({ x, v }) => { const e = evidenceLabel(x, v); return <li key={x.id}><button type="button" aria-pressed={x === cur?.x} className={s.marks[x.id] === 'acknowledged' ? 'done' : ''} onClick={() => s.set({ finding: x.id })}><i className={x.severity} aria-label={`${x.severity} priority`} /><b>{x.title}</b><span className={`tag ${e.cls}`}>{e.text}</span></button></li> })}</ul></details>)}
            {!list.length && <p className="quiet">{p.findings.length ? 'Nothing here with this filter.' : 'None of the rules matched this project. That does not prove it has no problems.'}</p>}</div>
        </Panel>
        {cur && <FindingDetail key={cur.x.id} p={p} f={cur.x} />}
      </div>
    </>
  )
}

function FindingDetail({ p, f }: { p: Project; f: Finding }) {
  const s = useProject()
  const v = verdict(f, s.runtime)
  const e = evidenceLabel(f, v)
  const mark = s.marks[f.id]
  const first = f.locs[0]
  return (
    <div className="stackv">
      <Panel>
        <h2 className="big">{f.title}</h2>
        <p className="meta"><span className={`tag ${e.cls}`}>{e.text}</span> <span>{f.severity[0].toUpperCase() + f.severity.slice(1)} priority</span> <span>{f.confidence[0].toUpperCase() + f.confidence.slice(1)} confidence</span></p>
        <p className="lead">{f.why}</p>
        {v?.state === 'verified' && <div className="proof"><p><b>One recorded request sent {v.total} queries in {ms(v.trace.ms)}.</b> Repeated from the same line:</p><ul>{v.repeats.slice(0, 6).map((r, i) => <li key={i}><b>{r.count}×</b><span><code>{r.sql}</code>{r.file && r.line ? <> from <Src loc={{ file: r.file, line: r.line }} /></> : null}</span></li>)}</ul><button type="button" className="link" onClick={() => { s.set({ trace: v.trace.id }); go('runtime') }}>Open that request</button></div>}
        {v?.state === 'not repeated' && <p className="quiet">{v.seen} recorded requests did not show repeated queries. The data may have been too small, or something else loads it.</p>}
        {v?.state === 'untested' && <p className="quiet">Not checked at run time. {s.runtime ? 'Call this endpoint while the project is connected.' : 'Connect the running project to test it.'}</p>}
        <h3>What to do next</h3><p className="lead">{f.next}</p>
        <div className="btns">
          <button type="button" className="ghost" aria-pressed={mark === 'investigating'} onClick={() => s.mark(f.id, mark === 'investigating' ? null : 'investigating')}>{mark === 'investigating' ? 'Marked for investigation' : 'Investigate later'}</button>
          <button type="button" className="ghost" aria-pressed={mark === 'acknowledged'} onClick={() => s.mark(f.id, mark === 'acknowledged' ? null : 'acknowledged')}>{mark === 'acknowledged' ? 'Acknowledged' : 'Acknowledge'}</button>
          {first && p.byId.has(first.file) && <button type="button" className="ghost" onClick={() => { s.set({ comp: first.file }); go('map') }}>Show on the map</button>}
        </div>
      </Panel>
      <Panel title="Evidence">{f.locs.slice(0, 6).map((l, i) => <div key={i} className="ev"><div className="ph"><b>{/^(the|queued|inside|imports|reads) /.test(l.note) ? l.note[0].toUpperCase() + l.note.slice(1) : l.note}</b><Src loc={l} /></div><Excerpt loc={l} around={i ? 1 : 3} /></div>)}{f.locs.length > 6 && <p className="cap">and {f.locs.length - 6} more places</p>}</Panel>
    </div>
  )
}

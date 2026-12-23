import { useRef, useState } from 'react'
import { canPickFolder, fromFileList, fromGithub, fromHandle, fromZip, type Imported } from '../../analyze/files'
import { DEFAULT_CONFIG } from '../../engine/config'
import { lab } from '../../lab'
import { go } from '../../nav'
import { store, useProject } from '../../projectStore'
import { num } from '../../ui/format'
import { Head, Panel } from '../../ui/parts'
import { Src } from './bits'

export function ProjectHome() {
  const s = useProject()
  return s.busy ? <Working /> : s.pending ? <Scope key={s.pending.name + s.pending.files.length} src={s.pending} /> : s.project ? <Overview /> : <Open />
}

function Working() {
  const { progress: p } = useProject()
  return (
    <>
      <Head title="Reading the project">Files are only read. Nothing is run, installed or sent anywhere.</Head>
      <Panel><div className="mission"><p role="status">{p?.stage ?? 'Starting'}{p?.total ? `, ${num(p.done)} of ${num(p.total)}` : p?.done ? `, ${num(p.done)} so far` : ''}</p>
        <div className="prog"><i style={{ width: `${p?.total ? (p.done / p.total) * 100 : 8}%` }} /></div>
        <button type="button" className="ghost" onClick={() => store.cancel()}>Cancel</button></div></Panel>
    </>
  )
}

function Open() {
  const s = useProject()
  const [url, setUrl] = useState('')
  const [over, setOver] = useState(false)
  const folder = useRef<HTMLInputElement>(null)
  const zip = useRef<HTMLInputElement>(null)
  const pick = async () => {
    if (!canPickFolder()) return folder.current?.click()
    try {
      const dir = await (window as unknown as { showDirectoryPicker(o: object): Promise<Parameters<typeof fromHandle>[0]> }).showDirectoryPicker({ mode: 'read' })
      void s.import((on, sig) => fromHandle(dir, on, sig))
    } catch { /* closed without choosing */ }
  }
  const openZip = (f?: File) => f && void s.import((on, sig) => fromZip(f, f.name, on, sig))
  return (
    <>
      <Head title="Open a project">Point the lab at a Python backend. It reads the code and draws what it finds: routes, services, models, queues and the problems between them.</Head>
      {s.error && <p className="alert" role="alert">{s.error}</p>}
      <div className="cols even">
        <Panel title="Your own project" className={over ? 'drop over' : 'drop'}>
          <div className="dropzone" onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f && /\.zip$/i.test(f.name)) openZip(f); else s.set({ error: 'Drop a .zip file here, or use “Choose a folder”.' }) }}>
            <div className="btns"><button type="button" className="primary" onClick={pick}>Choose a folder</button><button type="button" className="ghost" onClick={() => zip.current?.click()}>Open a .zip</button></div>
            <p className="quiet">or drop a .zip here</p>
            <input ref={folder} id="pick-folder" type="file" hidden multiple {...{ webkitdirectory: '' }} onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) void s.import((on, sig) => fromFileList(f, on, sig)) }} />
            <input ref={zip} id="pick-zip" type="file" accept=".zip" hidden onChange={(e) => { openZip(e.target.files?.[0]); e.target.value = '' }} />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); void s.import((on, sig) => fromGithub(url, on, sig)) }}>
            <label className="fieldv" htmlFor="gh-url">Public GitHub repository<input id="gh-url" type="text" placeholder="github.com/owner/repository" value={url} onChange={(e) => setUrl(e.target.value)} /></label>
            <button type="submit" className="ghost" disabled={!url.trim()}>Fetch from GitHub</button>
          </form>
        </Panel>
        <Panel title="No project at hand?">
          <p>The sample is a small Django shop with orders, payments and a Celery worker. It has a few real mistakes in it.</p>
          <p className="quiet">Its runtime data was recorded from an actual run on PostgreSQL and Redis, so you can try every screen.</p>
          <div><button type="button" className="primary" onClick={() => void s.sample()}>Open the sample shop</button></div>
        </Panel>
      </div>
      <div className="cols even">
        <Panel title="What it understands"><dl className="rows"><div><dt>In detail</dt><dd>Django, DRF, Flask, FastAPI</dd></div><div><dt>In part</dt><dd>Celery, SQLAlchemy, SQLModel, Compose</dd></div><div><dt>Not yet</dt><dd>GraphQL, Channels, other languages</dd></div></dl></Panel>
        <Panel title="What happens to your code"><p>It is read inside this browser and kept in its storage until you press Close project, so a reload does not lose it. It is never uploaded, run or changed.</p><p className="quiet">Files such as .env and private keys are skipped. Values that look like passwords or tokens are hidden before anything else sees them.</p></Panel>
      </div>
    </>
  )
}

function groupSkipped(src: Imported) {
  const m = new Map<string, string[]>()
  for (const x of src.skipped) m.set(x.why, [...(m.get(x.why) ?? []), x.path])
  return [...m].sort((a, b) => b[1].length - a[1].length)
}
function Skipped({ src }: { src: Imported }) {
  const g = groupSkipped(src)
  if (!g.length) return <p className="quiet">Nothing was left out.</p>
  return <div className="stackv tight">{g.map(([why, paths]) => <details key={why} className="more"><summary>{why[0].toUpperCase() + why.slice(1)} ({num(paths.length)})</summary><ul className="paths">{paths.slice(0, 100).map((x) => <li key={x}><code>{x}</code></li>)}{paths.length > 100 && <li>…and {num(paths.length - 100)} more</li>}</ul></details>)}</div>
}

function Scope({ src }: { src: Imported }) {
  const s = useProject()
  const [off, setOff] = useState<Set<string>>(new Set())
  const top = (p: string) => (p.includes('/') ? p.split('/')[0] : '(top level)')
  const dirs = new Map<string, { n: number; py: number; size: number }>()
  for (const f of src.files) { const d = dirs.get(top(f.path)) ?? { n: 0, py: 0, size: 0 }; d.n++; if (f.path.endsWith('.py')) d.py++; d.size += f.text.length; dirs.set(top(f.path), d) }
  const files = src.files.filter((f) => !off.has(top(f.path)))
  const py = files.filter((f) => f.path.endsWith('.py')).length
  return (
    <>
      <Head title={`Check the scope of ${src.name}`} side={<div className="btns"><button type="button" className="ghost" onClick={() => s.set({ pending: null })}>Cancel</button><button type="button" className="primary" disabled={!py} onClick={() => void s.analyse({ ...src, files, skipped: [...src.skipped, ...src.files.filter((f) => off.has(top(f.path))).map((f) => ({ path: f.path, why: 'switched off by you' }))] })}>Analyse {num(py)} Python files</button></div>}>Untick anything you don’t want analysed.</Head>
      <div className="cols even">
        <Panel title="Will be read"><ul className="scope">{[...dirs].sort((a, b) => a[0].localeCompare(b[0])).map(([d, x]) => <li key={d}><label><input type="checkbox" checked={!off.has(d)} onChange={(e) => { const o = new Set(off); if (e.target.checked) o.delete(d); else o.add(d); setOff(o) }} /><code>{d}</code></label><span>{num(x.py)} Python{x.n > x.py ? `, ${num(x.n - x.py)} config` : ''}</span></li>)}</ul></Panel>
        <Panel title="Left out"><Skipped src={src} /></Panel>
      </div>
    </>
  )
}

const ORIGIN = { folder: 'a folder on this computer', archive: 'a .zip archive', github: 'GitHub', sample: 'the built-in sample' }
function Overview() {
  const s = useProject()
  const p = s.project!
  const cfg = p.files.filter((f) => p.kindOf.get(f.path) === 'test').length
  const infra = p.components.filter((c) => !c.file)
  const has = (k: string) => infra.some((c) => c.kind === k)
  const high = p.findings.filter((f) => f.severity === 'high').length
  const apps = [...new Set(p.components.filter((c) => c.file).map((c) => c.app))].map((a) => ({ a, n: p.components.filter((c) => c.app === a && c.file).length, r: p.routes.filter((r) => p.appOf(r.loc.file) === a).length, lines: p.files.filter((f) => p.appOf(f.path) === a && p.byId.has(f.path)).reduce((x, f) => x + f.lines, 0) })).sort((x, y) => y.lines - x.lines)
  const most = Math.max(1, ...apps.map((x) => x.lines))
  const model = () => {
    // Only what the code shows is carried over. Everything else keeps the sandbox defaults.
    lab.reset({ ...DEFAULT_CONFIG, cache: has('cache'), queue: has('broker') }, { ...lab.workload, reads: 0.8 })
    go('topology')
  }
  return (
    <>
      <Head title={p.name} side={<div className="btns"><button type="button" className="ghost" disabled={!p.source.reload} title={p.source.reload ? undefined : 'Open the folder or file again to read changes'} onClick={() => void s.refresh()}>Analyse again</button><button type="button" className="ghost" onClick={() => s.close()}>Close project</button></div>}>
        {p.frameworks.length ? p.frameworks.map((f) => f.name + (f.version ? ` ${f.version}` : '')).join(', ') : 'No known framework was found, so this shows modules and imports only.'}{p.python ? `. Python ${p.python}` : ''}. Read from {ORIGIN[p.source.origin]} at {new Date(p.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.
      </Head>
      {s.error && <p className="alert" role="alert">{s.error}</p>}
      <div className="facts">
        <button type="button" onClick={() => go('map')}><b>{num(p.components.filter((c) => c.file).length)}</b>modules on the map</button>
        <button type="button" onClick={() => go('api')}><b>{num(p.routes.length)}</b>API endpoints</button>
        <button type="button" onClick={() => go('findings')} className={high ? 'hot' : ''}><b>{num(p.findings.length)}</b>findings{high ? `, ${high} high priority` : ''}</button>
        <button type="button" onClick={() => go('deps')}><b>{num(p.deps.length)}</b>packages</button>
        <button type="button" onClick={() => go('runtime')}><b>{s.runtime ? num(s.runtime.traces.length) : 'None'}</b>{s.runtime ? `requests ${s.mode === 'live' ? 'observed live' : 'recorded'}` : 'runtime data yet'}</button>
      </div>
      <div className="cols even">
        <Panel title="Where the code is"><ul className="bars">{apps.slice(0, 12).map((x) => <li key={x.a}><span>{x.a}</span><i><b style={{ width: `${(x.lines / most) * 100}%` }} /></i><em>{num(x.lines)} lines{x.r ? `, ${x.r} endpoint${x.r > 1 ? 's' : ''}` : ''}</em></li>)}</ul>{apps.length > 12 && <p className="cap">and {apps.length - 12} smaller packages</p>}
          {p.findings.length > 0 && <><h3>Look at these first</h3><ul className="names">{p.findings.slice(0, 4).map((f) => <li key={f.id}><button type="button" className="link warn" onClick={() => { s.set({ finding: f.id }); go('findings') }}>{f.title}</button></li>)}</ul></>}</Panel>
        <Panel title="What it is configured to use">
          {infra.length ? <ul className="infra">{infra.slice(0, 10).map((c) => <li key={c.id}><div><b>{c.label}</b><span>{c.note ?? KIND[c.kind]}</span></div><Src loc={c.locs[0]} /></li>)}</ul> : <p className="quiet">No database, cache, queue or outside service was found.</p>}
          <p className="cap">“Configured” means the code asks for it. Whether it runs is unknown until you connect the project.</p>
          {p.routes.length > 0 && <button type="button" className="ghost" onClick={model}>Try a similar setup in the sandbox</button>}
        </Panel>
      </div>
      <div className="cols even">
        <Panel title={`Not resolved (${num(p.unresolved.length)})`}>
          {p.unresolved.length ? <ul className="infra tall">{p.unresolved.slice(0, 60).map((u, i) => <li key={i}><div><b>{u.what}</b><span>{u.why}</span></div><Src loc={u.loc} /></li>)}</ul> : <p className="quiet">Every route and file could be followed. Imports and calls made through strings or reflection can still be missing.</p>}
        </Panel>
        <Panel title="Scope">
          <dl className="rows"><div><dt>Python files read</dt><dd>{num(p.files.length)}</dd></div><div><dt>of them tests</dt><dd>{num(cfg)}</dd></div><div><dt>Lines</dt><dd>{num(p.files.reduce((a, f) => a + f.lines, 0))}</dd></div></dl>
          <Skipped src={p.source} />
        </Panel>
      </div>
    </>
  )
}
const KIND: Record<string, string> = { database: 'Database', cache: 'Cache', broker: 'Message broker', worker: 'Background worker', external: 'Outside service', container: 'Container' }

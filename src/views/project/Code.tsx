import { useEffect, useMemo, useRef, useState } from 'react'
import { fns } from '../../analyze/project'
import { lineCosts, verdict } from '../../analyze/runtime'
import type { Loc, Project } from '../../analyze/types'
import { go } from '../../nav'
import { store, useProject } from '../../projectStore'
import { ms, num, plural } from '../../ui/format'
import { Head, Panel } from '../../ui/parts'
import { codeLines, Need } from './bits'

interface Dir { name: string; path: string; dirs: Map<string, Dir>; files: string[] }
function tree(paths: string[]): Dir {
  const root: Dir = { name: '', path: '', dirs: new Map(), files: [] }
  for (const p of paths) {
    let d = root
    const parts = p.split('/')
    for (const x of parts.slice(0, -1)) { let n = d.dirs.get(x); if (!n) d.dirs.set(x, (n = { name: x, path: d.path + x + '/', dirs: new Map(), files: [] })); d = n }
    d.files.push(p)
  }
  return root
}
function Branch({ d, current, flags, depth = 0 }: { d: Dir; current: string; flags: Set<string>; depth?: number }) {
  return (
    <ul>
      {[...d.dirs.values()].map((x) => <li key={x.path}><Fold d={x} current={current} flags={flags} depth={depth} /></li>)}
      {d.files.map((f) => <li key={f}><button type="button" aria-current={f === current ? 'true' : undefined} onClick={() => store.set({ loc: { file: f, line: 1 } })}>{f.slice(f.lastIndexOf('/') + 1)}{flags.has(f) && <i className="dotf" title="Has findings" />}</button></li>)}
    </ul>
  )
}
function Fold({ d, current, flags, depth }: { d: Dir; current: string; flags: Set<string>; depth: number }) {
  const holds = current.startsWith(d.path)
  const [open, setOpen] = useState(depth < 1 || holds)
  useEffect(() => { if (holds) setOpen(true) }, [holds])
  return <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}><summary>{d.name}</summary>{open && <Branch d={d} current={current} flags={flags} depth={depth + 1} />}</details>
}

interface Hit { label: string; what: string; loc: Loc }
function search(p: Project, q: string): Hit[] {
  const s = q.trim().toLowerCase()
  if (s.length < 2) return []
  const out: Hit[] = []
  const add = (label: string, what: string, loc: Loc) => { if (label.toLowerCase().includes(s)) out.push({ label, what, loc }) }
  for (const r of p.routes) add(`${r.method} ${r.path}`, 'route', r.loc)
  for (const f of p.files) {
    add(f.path, 'file', { file: f.path, line: 1 })
    for (const c of f.classes) add(c.name, 'class', { file: f.path, line: c.line })
    for (const x of fns(f)) add(x.qual, 'function', { file: f.path, line: x.line })
    for (const a of f.assigns) if (/^[A-Z_]{3,}$/.test(a.name)) add(a.name, 'setting', { file: f.path, line: a.line })
  }
  return out.sort((a, b) => Number(!a.label.toLowerCase().startsWith(s)) - Number(!b.label.toLowerCase().startsWith(s)) || a.label.length - b.label.length).slice(0, 40)
}

export function CodeExplorer() {
  const s = useProject()
  return s.project ? <Explorer p={s.project} /> : <><Head title="Code explorer">Read the source with its connections beside it.</Head><Need what="Files, callers and callees appear here." /></>
}

function Explorer({ p }: { p: Project }) {
  const s = useProject()
  const loc = s.loc && p.source.files.some((f) => f.path === s.loc!.file) ? s.loc : { file: (p.routes[0]?.loc ?? { file: p.source.files.find((f) => f.path.endsWith('.py'))!.path }).file, line: p.routes[0]?.loc.line ?? 1 }
  const src = p.source.files.find((f) => f.path === loc.file)!
  const [q, setQ] = useState('')
  const hits = useMemo(() => search(p, q), [p, q])
  const root = useMemo(() => tree(p.source.files.map((f) => f.path)), [p])
  const flags = useMemo(() => new Set(p.findings.flatMap((f) => f.locs.map((l) => l.file))), [p])
  const lines = useMemo(() => codeLines(src.text.replace(/\n$/, ''), src.path.endsWith('.py')), [src])
  const file = p.files.find((f) => f.path === loc.file)
  const finds = p.findings.filter((f) => f.locs.some((l) => l.file === loc.file))
  const costs = useMemo(() => lineCosts(s.runtime, loc.file), [s.runtime, loc.file])
  const fn = file && fns(file).filter((x) => x.line <= loc.line && x.end >= loc.line).sort((a, b) => b.line - a.line)[0]
  const pre = useRef<HTMLPreElement>(null)
  useEffect(() => { const el = pre.current?.children[loc.line - 1] as HTMLElement | undefined; if (el && pre.current) pre.current.scrollTop = Math.max(0, el.offsetTop - pre.current.offsetTop - 120) }, [loc.file, loc.line])
  const at = (l: Loc) => store.set({ loc: l })
  const callers = fn ? p.callers.get(fn) ?? [] : []
  const callees = fn ? p.callees.get(fn) ?? [] : []
  const routes = p.routes.filter((r) => r.loc.file === loc.file && (!fn || (r.loc.line >= fn.line && r.loc.line <= fn.end) || r.handler.includes(`.${fn.cls}`)))
  const cap = 4000
  return (
    <>
      <Head title="Code explorer" side={<div className="find"><input id="code-search" type="text" placeholder="File, class, function, route" aria-label="Search the project" value={q} onChange={(e) => setQ(e.target.value)} />{q.trim().length > 1 && <ul>{hits.length ? hits.map((h, i) => <li key={i}><button type="button" onClick={() => { at(h.loc); setQ('') }}>{h.label}<span>{h.what}</span></button></li>) : <li className="quiet">Nothing matches.</li>}</ul>}</div>}>Read-only. Select a line to see which function it belongs to and who calls it.</Head>
      <div className="cols code">
        <Panel className="tree"><Branch d={root} current={loc.file} flags={flags} /></Panel>
        <Panel className="reader" title={loc.file} side={<button type="button" className="link" disabled={!p.byId.has(loc.file)} onClick={() => { store.set({ comp: loc.file }); go('map') }}>Show on the map</button>}>
          <pre className="codeb full" ref={pre} tabIndex={0}>{lines.slice(0, cap).map((l, i) => {
            const f = finds.find((x) => x.locs.some((y) => y.file === loc.file && y.line === i + 1))
            const c = costs.get(i + 1)
            return <span key={i} className={`cl${i + 1 === loc.line ? ' hit' : ''}${f ? ' warned' : ''}`} onClick={() => at({ file: loc.file, line: i + 1 })}><i>{i + 1}</i>{l}{c && <em title="From the runtime data">{num(c.count)}× · {ms(c.ms / c.count)}</em>}{'\n'}</span>
          })}</pre>
          {lines.length > cap && <p className="cap">Only the first {num(cap)} lines are shown.</p>}
        </Panel>
        <div className="stackv">
          <Panel title={fn ? fn.qual : file?.module || 'This file'}>
            {fn ? <>
              <p className="quiet">Lines {fn.line} to {fn.end}{fn.async ? ', async' : ''}{fn.doc ? `. ${fn.doc.split('\n')[0]}` : ''}</p>
              <h3>Called by</h3>{callers.length ? <ul className="names">{callers.slice(0, 15).map((c, i) => <li key={i}><button type="button" className="link" onClick={() => at({ file: c.file.path, line: c.line })}>{c.fn?.qual ?? 'module level'}</button> <span className="quiet">{c.file.path}:{c.line}</span></li>)}</ul> : <p className="quiet">{routes.length ? 'The framework calls it for a route.' : 'No direct call was found. It may be called by a framework or through a name built at run time.'}</p>}
              <h3>Calls</h3>{callees.length ? <ul className="names">{callees.slice(0, 15).map((c, i) => <li key={i}><button type="button" className="link" onClick={() => at({ file: c.file.path, line: c.fn.line })}>{c.fn.qual}</button> <span className="quiet">{c.file.path}</span></li>)}</ul> : <p className="quiet">Nothing inside this project.</p>}
            </> : <p className="quiet">{file ? `${plural(file.classes.length, 'class', 'classes')}, ${plural(file.functions.length, 'function')} and ${plural(file.imports.length, 'import')}.` : 'Configuration file.'} Select a line inside a function to see its callers.</p>}
          </Panel>
          {routes.length > 0 && <Panel title="Routes here"><ul className="names">{routes.slice(0, 10).map((r) => <li key={r.id}><button type="button" className="link" onClick={() => { store.set({ route: r.id }); go('api') }}>{r.method} {r.path}</button></li>)}</ul></Panel>}
          {finds.length > 0 && <Panel title="Findings here"><ul className="names">{finds.map((f) => <li key={f.id}><button type="button" className="link warn" onClick={() => { store.set({ finding: f.id }); go('findings') }}>{f.title}</button>{verdict(f, s.runtime)?.state === 'verified' && <span className="tag verified">Verified</span>}</li>)}</ul></Panel>}
          {file && file.imports.length > 0 && <Panel title="Imports"><ul className="names mono">{[...new Map(file.imports.map((i) => [`${i.module}.${i.name ?? ''}`, i])).values()].slice(0, 25).map((i, n) => { const to = p.res.modules.get(`${i.module}.${i.name}`) ?? p.res.modules.get(i.module); return <li key={n}>{to ? <button type="button" className="link" onClick={() => at({ file: to.path, line: 1 })}>{i.module}{i.name ? `.${i.name}` : ''}</button> : <span className="quiet">{i.module}{i.name ? `.${i.name}` : ''}</span>}</li> })}</ul></Panel>}
        </div>
      </div>
    </>
  )
}

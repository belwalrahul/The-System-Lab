import { useMemo, useState } from 'react'
import { diffSnapshots, projectReport, takeSnapshot } from '../../analyze/snapshot'
import { useProject } from '../../projectStore'
import { num } from '../../ui/format'
import { Head, Panel } from '../../ui/parts'
import { saveFile } from '../../ui/save'
import { Copy, Need } from './bits'

const when = (t: number) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function Share() {
  const s = useProject()
  const p = s.project
  const [note, setNote] = useState('')
  const [a, setA] = useState(0)
  const report = useMemo(() => (p ? projectReport(p, s.runtime, s.mode === 'live', s.marks) : ''), [p, s.runtime, s.mode, s.marks])
  if (!p) return <><Head title="Report and snapshots">Keep a record of a project and see what changed.</Head><Need what="Reports are built from the analysis of an opened project." /></>
  const now = takeSnapshot(p)
  const old = s.snapshots[a] ?? s.snapshots[s.snapshots.length - 1]
  const diff = old && diffSnapshots(old, now)
  const same = diff?.every((d) => !d.added.length && !d.removed.length)
  const tell = (x: string) => { setNote(x); setTimeout(() => setNote(''), 4000) }
  const save = (name: string, text: string) => saveFile(name, text).then(() => tell('Saved'), () => tell('The download was not allowed'))
  return (
    <>
      <Head title="Report and snapshots" side={<div className="btns"><Copy text={report} label="Copy as Markdown" /><button type="button" className="primary" onClick={() => void save(`${p.name}-analysis.md`, report)}>Download report</button><span className="note" role="status">{note}</span></div>}>The report states where each conclusion comes from. It has file names and line numbers but no source code.</Head>
      <div className="cols even">
        <Panel title="Compare with an earlier analysis" side={<button type="button" className="ghost sm" onClick={() => { s.saveSnapshot(); setA(s.snapshots.length - 1); tell('Snapshot saved') }}>Save a snapshot now</button>}>
          {old ? <>
            <label className="fieldv" htmlFor="snap">Snapshot<select id="snap" value={s.snapshots.indexOf(old)} onChange={(e) => setA(Number(e.target.value))}>{s.snapshots.map((x, i) => <option key={i} value={i}>{when(x.at)}, {num(x.files)} files, {x.findings.length} findings</option>)}</select></label>
            {same ? <p className="quiet">Nothing changed since then. Edit the project, analyse it again from the overview, and the differences appear here.</p> : diff!.filter((d) => d.added.length || d.removed.length).map((d) => <div key={d.what}><h3>{d.what}</h3><ul className="chg">{d.removed.slice(0, 20).map((x) => <li key={`-${x}`} className="minus">{x}</li>)}{d.added.slice(0, 20).map((x) => <li key={`+${x}`} className="plus">{x}</li>)}</ul></div>)}
            <button type="button" className="ghost sm" onClick={() => void save(`${p.name}.snapshot.json`, JSON.stringify(old))}>Download this snapshot</button>
          </> : <p className="quiet">A snapshot keeps the names of modules, routes, packages and findings. Save one now, change the code, analyse again, and this shows what was added, removed or solved.</p>}
          <label className="filebtn ghost" htmlFor="snap-file">Open a snapshot file<input id="snap-file" type="file" accept=".json" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) try { s.addSnapshot(await f.text()); setA(s.snapshots.length - 1) } catch (x) { tell((x as Error).message) } }} /></label>
          <p className="cap">Snapshots stay in this browser. Download one to keep it or to use it elsewhere.</p>
        </Panel>
        <Panel title="Report preview"><pre className="codeb full report" tabIndex={0}>{report}</pre></Panel>
      </div>
    </>
  )
}

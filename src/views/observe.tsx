import { useMemo, useState } from 'react'
import { nodeName, nodesFor } from '../engine/config'
import { snapshotAt } from '../engine/run'
import type { Recording, Trace } from '../engine/types'
import { lab, useLab } from '../lab'
import { go } from '../nav'
import { clock, ms, num } from '../ui/format'
import { Events, Head, NodeDetails, Panel, Seg, Vitals, WorkloadForm } from '../ui/parts'
import { Topology } from '../ui/Topology'
import { Waterfall } from '../ui/Waterfall'

// Dots trail one second behind, because each second's sample is chosen when that second ends.
export const liveTraffic = { rec: () => lab.live, now: () => lab.sim.now - 1000 }

export function LiveTopology() {
  const l = useLab()
  const [sel, setSel] = useState('api-1')
  const nodes = nodesFor(l.config)
  const id = nodes.includes(sel) ? sel : 'api-1'
  const { nodes: stats, faults } = l.now
  const bad = nodes.filter((n) => stats[n] && stats[n].health !== 'healthy')
  return (
    <>
      <Head title="Live topology" side={<span className={`verdict ${bad.length ? 'warn' : 'good'}`}>{bad.length ? `${bad.map(nodeName).join(', ')} ${bad.length > 1 ? 'need' : 'needs'} attention` : 'Everything is healthy'}</span>}>
        A small online shop under steady traffic. Select any part to look inside it.
      </Head>
      <div className="cols wide">
        <Panel className="stage"><Topology nodes={nodes} snapshot={l.now} selected={id} onSelect={setSel} traffic={liveTraffic} label="Live system topology" />
          <p className="cap">Each dot is one sampled request from the simulation, slowed down so you can follow it. It turns red after a step fails. Bars show capacity in use.</p></Panel>
        <Panel className="insp"><NodeDetails id={id} snapshot={l.now} config={l.config} />
          {id !== 'client' && <button type="button" className="ghost" onClick={() => go('chaos', { target: id })}>Break this in the chaos lab</button>}</Panel>
      </div>
      <Vitals rec={l.live} />
      <div className="cols even">
        <Panel title="Traffic"><WorkloadForm id="live" value={l.workload} shapes={false} onChange={(w) => l.setWorkload(w)} /></Panel>
        <Panel title="Recent events" side={faults.length ? <span className="quiet">{faults.length} active fault{faults.length > 1 ? 's' : ''}</span> : undefined}>
          <Events events={[...l.sim.events].reverse()} limit={12} empty="Quiet so far. Raise the traffic past 600 requests per second, or break something in the chaos lab." /></Panel>
      </div>
    </>
  )
}

type Filter = 'all' | 'hit' | 'miss' | 'order' | 'slow' | 'failed'
const dur = (t: Trace) => t.end - t.start
function choose(rec: Recording, f: Filter): Trace[] {
  const t = rec.traces
  if (f === 'slow') return [...t].sort((a, b) => dur(b) - dur(a)).slice(0, 60)
  return t.filter((x) => f === 'all' ? true : f === 'hit' ? x.cache === 'hit' : f === 'miss' ? x.cache === 'miss' : f === 'order' ? x.method === 'POST' : x.status >= 500).slice(-60).reverse()
}

export function RequestExplorer() {
  const l = useLab()
  const [src, setSrc] = useState(l.focus.rec)
  const [filter, setFilter] = useState<Filter>('all')
  const [stamp, setStamp] = useState(0)
  // The list is a still copy, so rows do not move while someone is reading them.
  const rec = useMemo(() => {
    const r = lab.recording(src)
    return { ...r, traces: [...r.traces], snapshots: [...r.snapshots] }
  }, [src, stamp])
  const list = useMemo(() => {
    const c = choose(rec, filter)
    const f = rec.traces.find((t) => t.id === lab.focus.trace)
    return filter === 'all' && f && !c.includes(f) ? [f, ...c] : c
  }, [rec, filter])
  const [pick, setPick] = useState<string | undefined>(l.focus.trace)
  const [versus, setVersus] = useState(false)
  const t = list.find((x) => x.id === pick) ?? (filter === 'all' && !pick ? list.find((x) => x.cache === 'miss') : undefined) ?? list[0]
  // The other half of a hit-or-miss comparison: the same kind of read with the opposite outcome.
  const other = useMemo(() => {
    if (!t || (t.cache !== 'hit' && t.cache !== 'miss')) return
    const want = t.cache === 'hit' ? 'miss' : 'hit'
    const c = rec.traces.filter((x) => x.cache === want && x.status === 200 && !x.retries).sort((a, b) => dur(a) - dur(b))
    return c[c.length >> 1]
  }, [t, rec])
  const both = versus && t && other
  const longest = t && t.spans.length ? t.spans.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a)) : undefined
  return (
    <>
      <Head title="Request explorer" side={<label className="inline">Recording <select id="req-src" value={src} onChange={(e) => { setSrc(e.target.value); setPick(undefined) }}><option value="live">Live system</option>{l.runs.map((r) => <option key={r.id} value={r.id}>{r.spec.name}</option>)}</select></label>}>
        Follow one request from click to answer, and see where its time went.
      </Head>
      <div className="cols list">
        <Panel title="Requests" side={src === 'live' ? <button type="button" className="link" onClick={() => { setStamp(stamp + 1); setPick(undefined) }}>Load newest</button> : undefined}>
          <Seg label="Filter requests" value={filter} onChange={(f) => { setFilter(f); setPick(undefined) }} options={[{ v: 'all', l: 'All' }, { v: 'hit', l: 'Cache hit' }, { v: 'miss', l: 'Cache miss' }, { v: 'order', l: 'Orders' }, { v: 'slow', l: 'Slowest' }, { v: 'failed', l: 'Failed' }]} />
          {list.length ? <ul className="reqs">{list.map((x) => <li key={x.id}><button type="button" aria-pressed={x === t} onClick={() => setPick(x.id)}><span className={x.status >= 500 ? 'bad' : ''}>{x.status}</span><b>{x.method} {x.path}</b><span>{ms(dur(x))}</span></button></li>)}</ul>
            : <p className="quiet">No {filter === 'failed' ? 'failed requests' : 'requests like this'} in this recording. {filter === 'failed' && 'Try the Retry storm recording, or break something in the chaos lab.'}</p>}
        </Panel>
        {t ? <div className="stackv">
          <Panel className="stage"><Topology nodes={Object.keys(snapshotAt(rec, t.end)?.nodes ?? {}).length ? order(Object.keys(snapshotAt(rec, t.end)!.nodes)) : nodesFor(rec.spec.config)} trace={t} label={`Route of ${t.id}`} /></Panel>
          <Panel title={`${t.method} ${t.path}`} side={other && <button type="button" className="ghost sm" aria-pressed={versus} onClick={() => setVersus(!versus)}>{versus ? 'Stop comparing' : `Compare with a cache ${t.cache === 'hit' ? 'miss' : 'hit'}`}</button>}>
            <p className="lead">{story(t)}{longest && dur(t) > 20 && !both ? ` The longest step was “${longest.name}” in ${nodeName(longest.node)}, at ${ms(longest.end - longest.start)}.` : ''}
              {both ? ` The cache ${other.cache} took ${ms(dur(other))}, so the ${t.cache === 'miss' ? 'miss' : 'hit'} was ${ms(Math.abs(dur(t) - dur(other)))} ${dur(t) > dur(other) ? 'slower' : 'faster'}.` : ''}</p>
            <Waterfall trace={t} scale={both ? Math.max(dur(t), dur(other)) : undefined} />
            {both && <><h3 className="vs">{other.method} {other.path}, cache {other.cache}</h3><Waterfall trace={other} scale={Math.max(dur(t), dur(other))} /></>}
            <dl className="rows two">
              {([['Request', t.id], ['Sent at', clock(t.start)], ['Status', String(t.status)], ['Total time', ms(dur(t))], ['Handled by', t.replica ? nodeName(t.replica) : 'nobody'], ['Cache', { hit: 'Hit', miss: 'Miss', bypass: 'Unavailable', none: 'Not used' }[t.cache]], ['Database calls', num(t.dbCalls)], ['Retries', num(t.retries)]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            </dl>
            {t.job && <p className="cap">After the answer was sent, {nodeName(t.job.worker)} finished the order. It waited {ms(t.job.start - t.job.queuedAt)} in the queue and took {ms(t.job.end - t.job.start)}.</p>}
            <button type="button" className="ghost" onClick={() => go('replay', { rec: src, t: t.end })}>See the whole system at {clock(t.end)}</button>
          </Panel>
        </div> : <Panel><p className="quiet">Pick another filter to see a request.</p></Panel>}
      </div>
    </>
  )
}

/** Snapshot keys arrive in recording order; the topology wants them in request order. */
const RANK = ['client', 'lb', 'api', 'cache', 'db', 'db-replica', 'broker', 'worker']
export const order = (ids: string[]) => [...ids].sort((a, b) => RANK.indexOf(a.replace(/-\d+$/, '')) - RANK.indexOf(b.replace(/-\d+$/, '')) || a.localeCompare(b))

function story(t: Trace): string {
  const d = ms(dur(t))
  if (t.status >= 500) return `Failed after ${d}: ${t.error?.toLowerCase().replace('api', 'API') ?? 'unknown error'}.`
  if (t.method === 'POST') return t.status === 202 ? `The order was saved and handed to the queue, so the customer had an answer in ${d}.` : `The customer waited ${d} while payment, email and stock were handled.`
  if (t.cache === 'hit') return `Redis had the item, so the database was never asked. Done in ${d}.`
  if (t.cache === 'miss') return `Redis did not have the item, so the API read it from the database and stored it for next time. Done in ${d}.`
  if (t.cache === 'bypass') return `Redis did not answer, so the API went straight to the database. Done in ${d}.`
  return `The API read the item from the database. Done in ${d}.`
}

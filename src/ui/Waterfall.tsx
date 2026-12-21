import { nodeName } from '../engine/config'
import type { Trace } from '../engine/types'
import { ms } from './format'

const WORD: Record<string, string> = { hit: 'Hit', miss: 'Miss', error: 'Failed', timeout: 'Timed out', cut: 'Abandoned' }

export function Waterfall({ trace, scale }: { trace: Trace; scale?: number }) {
  const total = trace.end - trace.start
  const max = Math.max(scale ?? total, 1)
  return (
    <div className="wf" role="table" aria-label={`Timeline of ${trace.id}`}>
      <div className="wfx" aria-hidden="true"><span />{<span className="ruler">{[0, 0.25, 0.5, 0.75, 1].map((f) => <b key={f} style={{ left: `${f * 100}%` }}>{ms(max * f)}</b>)}</span>}</div>
      {trace.spans.map((s, i) => {
        const left = ((s.start - trace.start) / max) * 100
        const w = Math.max(0.35, ((s.end - s.start) / max) * 100)
        const bad = s.status === 'error' || s.status === 'timeout' || s.status === 'cut'
        return (
          <div className="wfr" role="row" key={i}>
            <span role="cell" className="wfn"><b>{nodeName(s.node)}</b>{s.name}</span>
            <span role="cell" className="wfb"><i className={bad ? 'bad' : s.status === 'miss' ? 'miss' : s.status === 'hit' ? 'hit' : ''} style={{ left: `${left}%`, width: `${w}%` }} />
              <em style={left + w > 62 ? { right: `${100 - left + 1}%` } : { left: `${left + w + 1}%` }}>{ms(s.end - s.start)}{WORD[s.status] ? ` · ${WORD[s.status]}` : ''}{s.note ? ` · ${s.note}` : ''}</em></span>
          </div>
        )
      })}
    </div>
  )
}

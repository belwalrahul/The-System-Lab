import { useEffect, useRef, useState } from 'react'
import { clock } from './format'

export interface Series { name: string; color: string; dash?: boolean; points: [number, number | null][] }
interface Props {
  title: string
  series: Series[]
  fmt: (n: number) => string
  xFmt?: (n: number) => string
  height?: number
  bands?: { from: number; to: number; label: string }[]
  marks?: { t: number; level: string }[]
  cursor?: number
  onPick?: (x: number) => void
  max?: number
  minMax?: number
  xTicks?: number[]
}

function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v || 1))
  for (const m of [1, 1.5, 2, 3, 4, 5, 8, 10]) if (m * p >= v) return m * p
  return v
}

export function Chart({ title, series, fmt, xFmt = clock, height = 190, bands = [], marks = [], cursor, onPick, max, minMax = 0, xTicks }: Props) {
  const box = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(600)
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width)))
    ro.observe(box.current!)
    return () => ro.disconnect()
  }, [])
  const xs = series.flatMap((s) => s.points.map((p) => p[0]))
  const x0 = Math.min(...xs, Infinity)
  const x1 = Math.max(...xs, -Infinity)
  const empty = !xs.length
  const top = max ?? niceMax(Math.max(minMax, ...series.flatMap((s) => s.points.map((p) => p[1] ?? 0))))
  const L = 54
  const B = 24
  const T = bands.length ? 26 : 10
  const R = 10
  const X = (x: number) => L + ((x - x0) / (x1 - x0 || 1)) * (w - L - R)
  const Y = (y: number) => T + (1 - Math.min(y, top) / top) * (height - T - B)
  const line = (s: Series) => {
    let d = ''
    let pen = false
    for (const [x, y] of s.points) {
      if (y === null) { pen = false; continue }
      d += `${pen ? 'L' : 'M'}${X(x).toFixed(1)} ${Y(y).toFixed(1)}`
      pen = true
    }
    return d
  }
  const at = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect()
    return Math.min(x1, Math.max(x0, x0 + ((e.clientX - r.left - L) / (w - L - R)) * (x1 - x0)))
  }
  const near = (s: Series, x: number) => s.points.reduce<[number, number | null] | null>((a, p) => (!a || Math.abs(p[0] - x) < Math.abs(a[0] - x) ? p : a), null)
  const ticks = w < 420 ? 3 : 5
  return (
    <figure className="chart">
      <figcaption>
        <span>{title}</span>
        {series.length > 1 && <span className="keys">{series.map((s) => <span key={s.name}><svg width="22" height="8"><path d="M1 4H21" stroke={s.color} strokeWidth="2.5" strokeDasharray={s.dash ? '4 3' : undefined} /></svg>{s.name}</span>)}</span>}
      </figcaption>
      <div ref={box} className="plot" onPointerMove={(e) => !empty && setHover(at(e))} onPointerLeave={() => setHover(null)} onClick={(e) => !empty && onPick?.(at(e as unknown as React.PointerEvent))} style={{ height, cursor: onPick ? 'pointer' : undefined }}>
        <svg width={w} height={height} role="img" aria-label={`${title}. ${series.map((s) => { const v = s.points.map((p) => p[1]).filter((v): v is number => v !== null); return v.length ? `${s.name}: from ${fmt(Math.min(...v))} to ${fmt(Math.max(...v))}` : s.name }).join('. ')}`}>
          {[0, 0.5, 1].map((f) => <g key={f}><path className="grid" d={`M${L} ${Y(top * f)}H${w - R}`} /><text className="ax" x={L - 8} y={Y(top * f) + 4} textAnchor="end">{fmt(top * f)}</text></g>)}
          {!empty && <>
            {bands.map((b, i) => <g key={i}><rect className="band" x={X(Math.max(x0, b.from))} width={Math.max(0, X(Math.min(x1, b.to)) - X(Math.max(x0, b.from)))} y={T} height={height - T - B} /><text className="ax bandl" x={X(Math.max(x0, b.from))} y={T - 9}>{b.label}</text></g>)}
            {(xTicks?.filter((x) => x >= x0 && x <= x1) ?? Array.from({ length: ticks }, (_, i) => x0 + ((x1 - x0) * i) / (ticks - 1))).map((x, i) => <text key={i} className="ax" x={X(x)} y={height - 6} textAnchor={x === x0 ? 'start' : x >= x1 ? 'end' : 'middle'}>{xFmt(x)}</text>)}
            {series.map((s) => <path key={s.name} d={line(s)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeDasharray={s.dash ? '5 4' : undefined} />)}
            {marks.map((m, i) => <path key={i} className={`mk ${m.level}`} d={`M${X(m.t)} ${height - B}v-7`} />)}
            {cursor !== undefined && <path className="cur" d={`M${X(Math.min(x1, Math.max(x0, cursor)))} ${T}V${height - B}`} />}
            {hover !== null && <>
              <path className="hov" d={`M${X(hover)} ${T}V${height - B}`} />
              {series.map((s) => { const p = near(s, hover); return p && p[1] !== null ? <circle key={s.name} cx={X(p[0])} cy={Y(p[1])} r="4" fill={s.color} className="pt" /> : null })}
            </>}
          </>}
        </svg>
        {hover !== null && !empty && (
          <div className="tip" style={X(hover) > w / 2 ? { right: w - X(hover) + 10 } : { left: X(hover) + 10 }}>
            <b>{xFmt(near(series[0], hover)?.[0] ?? hover)}</b>
            {series.map((s) => { const p = near(s, hover); return <span key={s.name}>{s.name}: {p?.[1] === null || !p ? 'no data' : fmt(p[1])}</span> })}
          </div>
        )}
      </div>
    </figure>
  )
}

export function Spark({ values, max }: { values: (number | null)[]; max?: number }) {
  const top = max ?? Math.max(1e-9, ...values.map((v) => v ?? 0)) * 1.15
  let d = ''
  let pen = false
  values.forEach((v, i) => {
    if (v === null) { pen = false; return }
    d += `${pen ? 'L' : 'M'}${((i / Math.max(1, values.length - 1)) * 100).toFixed(1)} ${(27 - (Math.min(v, top) / top) * 25).toFixed(1)}`
    pen = true
  })
  return <svg className="spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"><path d={d} vectorEffect="non-scaling-stroke" /></svg>
}

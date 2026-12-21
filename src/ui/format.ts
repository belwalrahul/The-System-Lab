export const num = (n: number) => Math.round(n).toLocaleString('en')
export const ms = (n: number | null | undefined) =>
  n === null || n === undefined ? '–' : n >= 1000 ? `${(n / 1000).toFixed(2)} s` : n === 0 ? '0 ms' : n < 10 ? `${n.toFixed(1)} ms` : `${Math.round(n)} ms`
export const plural = (n: number, one: string, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`
export const pct = (n: number | null | undefined, d = 0) => (n === null || n === undefined ? '–' : `${(n * 100).toFixed(d)}%`)
export { clock } from '../engine/report'
